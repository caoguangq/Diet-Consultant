package com.dietadvisor.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.BluetoothStatusCodes;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Base64;
import android.view.WindowManager;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.UUID;

/**
 * 阿福 AFU-WL-TZ-A1 体重秤的 BLE 薄传输层：
 * 只负责权限、扫描、连接、开启 notify 与串行写；协议帧的编解码在 JS 侧完成。
 */
@CapacitorPlugin(
        name = "ScaleBle",
        permissions = {
                @Permission(
                        alias = "blePermission",
                        strings = {
                                Manifest.permission.BLUETOOTH_SCAN,
                                Manifest.permission.BLUETOOTH_CONNECT
                        }
                ),
                @Permission(
                        alias = "locationPermission",
                        strings = { Manifest.permission.ACCESS_FINE_LOCATION }
                )
        }
)
public class ScaleBlePlugin extends Plugin {

    private static final UUID SVC_FFB0 = UUID.fromString("0000ffb0-0000-1000-8000-00805f9b34fb");
    private static final UUID CHAR_FFB1 = UUID.fromString("0000ffb1-0000-1000-8000-00805f9b34fb");
    private static final UUID CHAR_FFB2 = UUID.fromString("0000ffb2-0000-1000-8000-00805f9b34fb");
    private static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");

    private static class PendingWrite {
        final byte[] data;
        final PluginCall call;

        PendingWrite(byte[] data, PluginCall call) {
            this.data = data;
            this.call = call;
        }
    }

    private BluetoothLeScanner scanner;
    private ScanCallback scanCallback;
    private BluetoothGatt gatt;
    private BluetoothGattCharacteristic writeChar;
    private BluetoothGattCharacteristic notifyChar;
    private PluginCall connectCall;
    private final Deque<PendingWrite> writeQueue = new ArrayDeque<>();
    private boolean writeBusy = false;

    @Override
    protected void handleOnDestroy() {
        stopScanInternal();
        teardown(false);
        super.handleOnDestroy();
    }

    private BluetoothAdapter getAdapter() {
        BluetoothManager bm = (BluetoothManager) getContext().getSystemService(Context.BLUETOOTH_SERVICE);
        return bm == null ? null : bm.getAdapter();
    }

    private boolean isGranted(String permission) {
        if (Build.VERSION.SDK_INT < 23) return true;
        return getContext().checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasBlePermissions() {
        if (Build.VERSION.SDK_INT >= 31) {
            return isGranted(Manifest.permission.BLUETOOTH_SCAN)
                    && isGranted(Manifest.permission.BLUETOOTH_CONNECT);
        }
        return isGranted(Manifest.permission.ACCESS_FINE_LOCATION);
    }

    private void emitError(String message) {
        JSObject data = new JSObject();
        data.put("message", message);
        notifyListeners("error", data);
    }

    @SuppressLint("MissingPermission")
    private void setKeepScreenOn(final boolean on) {
        final Activity activity = getActivity();
        if (activity == null) return;
        activity.runOnUiThread(() -> {
            if (on) {
                activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            } else {
                activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            }
        });
    }

    @PluginMethod
    public void ensurePermissions(PluginCall call) {
        BluetoothAdapter adapter = getAdapter();
        if (adapter == null) {
            call.reject("此设备不支持蓝牙");
            return;
        }
        if (!adapter.isEnabled()) {
            call.reject("请先打开手机蓝牙");
            return;
        }
        if (hasBlePermissions()) {
            call.resolve();
            return;
        }
        if (Build.VERSION.SDK_INT >= 31) {
            requestPermissionForAlias("blePermission", call, "onPermissionsResult");
        } else {
            requestPermissionForAlias("locationPermission", call, "onPermissionsResult");
        }
    }

    @PermissionCallback
    private void onPermissionsResult(PluginCall call) {
        if (hasBlePermissions()) {
            call.resolve();
        } else {
            call.reject("需要蓝牙权限才能连接体重秤");
        }
    }

    @SuppressLint("MissingPermission")
    private void stopScanInternal() {
        ScanCallback cb = scanCallback;
        scanCallback = null;
        if (cb == null) return;
        try {
            BluetoothAdapter adapter = getAdapter();
            if (adapter != null && adapter.isEnabled()) {
                BluetoothLeScanner s = adapter.getBluetoothLeScanner();
                if (s != null) s.stopScan(cb);
            }
        } catch (Exception ignored) {
            /* 蓝牙已关闭等情况忽略 */
        }
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void startScan(PluginCall call) {
        BluetoothAdapter adapter = getAdapter();
        if (adapter == null || !adapter.isEnabled()) {
            call.reject("请先打开手机蓝牙");
            return;
        }
        if (!hasBlePermissions()) {
            call.reject("需要蓝牙权限才能连接体重秤");
            return;
        }
        BluetoothLeScanner leScanner = adapter.getBluetoothLeScanner();
        if (leScanner == null) {
            call.reject("BLE 扫描不可用");
            return;
        }
        stopScanInternal();
        scanner = leScanner;
        ScanCallback cb = new ScanCallback() {
            @Override
            public void onScanResult(int callbackType, ScanResult result) {
                try {
                    BluetoothDevice device = result.getDevice();
                    String name = "";
                    if (result.getScanRecord() != null && result.getScanRecord().getDeviceName() != null) {
                        name = result.getScanRecord().getDeviceName();
                    } else if (device != null && device.getName() != null) {
                        name = device.getName();
                    }
                    byte[] ad = result.getScanRecord() != null && result.getScanRecord().getBytes() != null
                            ? result.getScanRecord().getBytes()
                            : new byte[0];
                    JSObject ev = new JSObject();
                    ev.put("name", name);
                    ev.put("address", device == null ? "" : device.getAddress());
                    ev.put("rssi", result.getRssi());
                    ev.put("ad", Base64.encodeToString(ad, Base64.NO_WRAP));
                    notifyListeners("deviceFound", ev);
                } catch (Exception e) {
                    emitError("读取扫描结果失败");
                }
            }

            @Override
            public void onScanFailed(int errorCode) {
                emitError("扫描失败: " + errorCode);
            }
        };
        scanCallback = cb;
        ScanSettings settings = new ScanSettings.Builder()
                .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
                .build();
        try {
            leScanner.startScan(null, settings, cb);
        } catch (Exception e) {
            scanCallback = null;
            call.reject("扫描失败，请检查蓝牙权限");
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void stopScan(PluginCall call) {
        stopScanInternal();
        call.resolve();
    }

    private void failPending(String message) {
        PluginCall cc;
        List<PendingWrite> pending;
        synchronized (this) {
            cc = connectCall;
            connectCall = null;
            pending = new ArrayList<>(writeQueue);
            writeQueue.clear();
            writeBusy = false;
        }
        if (cc != null) cc.reject(message);
        for (PendingWrite p : pending) p.call.reject(message);
    }

    private void teardown(boolean notifyDisconnected) {
        stopScanInternal();
        failPending("连接已断开，请重试");
        BluetoothGatt g;
        synchronized (this) {
            g = gatt;
            gatt = null;
            writeChar = null;
            notifyChar = null;
        }
        if (g != null) {
            try {
                g.disconnect();
            } catch (Exception ignored) {
                /* ignore */
            }
            try {
                g.close();
            } catch (Exception ignored) {
                /* ignore */
            }
        }
        setKeepScreenOn(false);
        if (notifyDisconnected) notifyListeners("disconnected", new JSObject());
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void connect(PluginCall call) {
        String address = call.getString("address");
        if (address == null || address.isEmpty()) {
            call.reject("缺少体重秤地址");
            return;
        }
        BluetoothAdapter adapter = getAdapter();
        if (adapter == null || !adapter.isEnabled()) {
            call.reject("请先打开手机蓝牙");
            return;
        }
        if (!hasBlePermissions()) {
            call.reject("需要蓝牙权限才能连接体重秤");
            return;
        }
        stopScanInternal();
        teardown(false);
        BluetoothDevice device;
        try {
            device = adapter.getRemoteDevice(address);
        } catch (Exception e) {
            call.reject("无效的体重秤地址");
            return;
        }
        connectCall = call;
        BluetoothGatt newGatt = device.connectGatt(getContext(), false, gattCallback, BluetoothDevice.TRANSPORT_LE);
        synchronized (this) {
            gatt = newGatt;
        }
        if (newGatt == null) {
            connectCall = null;
            call.reject("连接体重秤失败");
        }
    }

    @SuppressLint("MissingPermission")
    @PluginMethod
    public void disconnect(PluginCall call) {
        teardown(false);
        call.resolve();
    }

    @PluginMethod
    public void write(PluginCall call) {
        String data = call.getString("data");
        if (data == null) {
            call.reject("缺少写入数据");
            return;
        }
        byte[] bytes;
        try {
            bytes = Base64.decode(data, Base64.DEFAULT);
        } catch (Exception e) {
            call.reject("写入数据格式错误");
            return;
        }
        synchronized (this) {
            writeQueue.add(new PendingWrite(bytes, call));
        }
        nextWrite();
    }

    @SuppressLint("MissingPermission")
    @SuppressWarnings("deprecation")
    private void nextWrite() {
        PendingWrite item;
        BluetoothGatt g;
        BluetoothGattCharacteristic c;
        synchronized (this) {
            if (writeBusy) return;
            item = writeQueue.peek();
            g = gatt;
            c = writeChar;
            if (item == null) return;
            if (g == null || c == null) {
                writeBusy = false;
            } else {
                writeBusy = true;
            }
        }
        if (g == null || c == null) {
            failPending("与体重秤通信失败，请重试");
            return;
        }
        boolean ok;
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                ok = g.writeCharacteristic(c, item.data, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT)
                        == BluetoothStatusCodes.SUCCESS;
            } else {
                c.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                c.setValue(item.data);
                ok = g.writeCharacteristic(c);
            }
        } catch (Exception e) {
            ok = false;
        }
        if (!ok) {
            PluginCall toReject;
            synchronized (this) {
                writeBusy = false;
                PendingWrite head = writeQueue.poll();
                toReject = head == null ? null : head.call;
            }
            if (toReject != null) toReject.reject("与体重秤通信失败，请重试");
            nextWrite();
        }
    }

    @SuppressLint("MissingPermission")
    @SuppressWarnings("deprecation")
    private void enableNotify(BluetoothGatt g, BluetoothGattCharacteristic nc) {
        boolean ok = g.setCharacteristicNotification(nc, true);
        BluetoothGattDescriptor desc = nc.getDescriptor(CCCD);
        if (!ok || desc == null) {
            failPending("与体重秤通信失败，请重试");
            teardown(true);
            return;
        }
        byte[] value = new byte[] { 0x01, 0x00 };
        boolean started;
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                started = g.writeDescriptor(desc, value) == BluetoothStatusCodes.SUCCESS;
            } else {
                desc.setValue(value);
                started = g.writeDescriptor(desc);
            }
        } catch (Exception e) {
            started = false;
        }
        if (!started) {
            failPending("与体重秤通信失败，请重试");
            teardown(true);
        }
    }

    private void emitNotification(BluetoothGattCharacteristic c, byte[] value) {
        if (c == null || value == null) return;
        if (!CHAR_FFB2.equals(c.getUuid())) return;
        JSObject ev = new JSObject();
        ev.put("data", Base64.encodeToString(value, Base64.NO_WRAP));
        notifyListeners("notification", ev);
    }

    private void finishWrite(int status) {
        PendingWrite finished = null;
        List<PluginCall> toReject = new ArrayList<>();
        synchronized (this) {
            writeBusy = false;
            if (status != BluetoothGatt.GATT_SUCCESS) {
                for (PendingWrite p : writeQueue) toReject.add(p.call);
                writeQueue.clear();
            } else {
                finished = writeQueue.poll();
            }
        }
        if (finished != null) {
            finished.call.resolve();
            nextWrite();
            return;
        }
        for (PluginCall c : toReject) c.reject("与体重秤通信失败，请重试");
    }

    private final BluetoothGattCallback gattCallback = new BluetoothGattCallback() {
        @SuppressLint("MissingPermission")
        @Override
        public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
            if (g != gatt) return;
            if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                teardown(true);
                return;
            }
            if (status != BluetoothGatt.GATT_SUCCESS) {
                emitError("连接状态异常 status=" + status);
                failPending("连接已断开，请重试");
                teardown(true);
                return;
            }
            if (newState == BluetoothProfile.STATE_CONNECTED) {
                g.discoverServices();
            }
        }

        @SuppressLint("MissingPermission")
        @Override
        public void onServicesDiscovered(BluetoothGatt g, int status) {
            if (g != gatt) return;
            if (status != BluetoothGatt.GATT_SUCCESS) {
                emitError("服务发现失败 status=" + status);
                failPending("连接已断开，请重试");
                teardown(true);
                return;
            }
            BluetoothGattService svc = g.getService(SVC_FFB0);
            BluetoothGattCharacteristic wc = svc == null ? null : svc.getCharacteristic(CHAR_FFB1);
            BluetoothGattCharacteristic nc = svc == null ? null : svc.getCharacteristic(CHAR_FFB2);
            if (wc == null || nc == null) {
                failPending("与体重秤通信失败，请重试");
                teardown(true);
                return;
            }
            synchronized (ScaleBlePlugin.this) {
                writeChar = wc;
                notifyChar = nc;
            }
            enableNotify(g, nc);
        }

        @Override
        public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor descriptor, int status) {
            if (g != gatt) return;
            if (!CCCD.equals(descriptor.getUuid())) return;
            if (status != BluetoothGatt.GATT_SUCCESS) {
                failPending("与体重秤通信失败，请重试");
                teardown(true);
                return;
            }
            setKeepScreenOn(true);
            PluginCall call;
            synchronized (ScaleBlePlugin.this) {
                call = connectCall;
                connectCall = null;
            }
            if (call != null) call.resolve();
        }

        @Override
        public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            if (g != gatt) return;
            finishWrite(status);
        }

        @Deprecated
        @Override
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
            if (g != gatt) return;
            @SuppressWarnings("deprecation")
            byte[] value = c.getValue();
            emitNotification(c, value);
        }

        @Override
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value) {
            if (g != gatt) return;
            emitNotification(c, value);
        }
    };
}
