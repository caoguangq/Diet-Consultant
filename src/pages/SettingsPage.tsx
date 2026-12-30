import { useEffect, useRef, useState } from 'react'
import {
  DEFAULT_PROVIDERS, getActiveProviderId, getProfile, getProviders, getTargets, saveProfile, saveProviders, saveTargets,
  setActiveProviderId, uid,
} from '../services/recordService'
import { isCommandCodeProvider, testConnection } from '../services/aiClient'
import { fetchCommandCodeModels, formatForEndpoints, isModelSupported } from '../services/modelCatalog'
import type { CatalogModel } from '../services/modelCatalog'
import { PROVIDER_PRESETS, applyPreset, detectPreset, formatExtraHeaders, parseExtraHeaders } from '../services/providerPresets'
import type { PresetKey } from '../services/providerPresets'
import { calcBmr, calcTargets, calcTdee } from '../services/nutrition'
import { exportBackup, importBackup, importRulesDoc } from '../services/transferService'
import type { Profile, ProviderConfig, Targets } from '../types'
import { todayStr } from '../services/date'

const MODEL_SUGGESTIONS = ['deepseek/deepseek-v4.1-flash', 'deepseek-v4.1-flash-1017', 'qwen3.8-max', 'claude-opus-5-5', 'deepseek-chat']

export default function SettingsPage() {
  const [providers, setProviders] = useState<ProviderConfig[]>([])
  const [activeId, setActiveId] = useState('')
  const [targets, setTargets] = useState<Targets | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [editing, setEditing] = useState<ProviderConfig | null>(null)
  const [editingIsNew, setEditingIsNew] = useState(false)
  const [preset, setPreset] = useState<PresetKey>('commandcode')
  const [headersText, setHeadersText] = useState('')
  const [headersError, setHeadersError] = useState('')
  const [fetchingModels, setFetchingModels] = useState(false)
  const [modelOptions, setModelOptions] = useState<CatalogModel[]>([])
  const [modelsMsg, setModelsMsg] = useState('')
  const [modelsError, setModelsError] = useState('')
  const [testMsg, setTestMsg] = useState('')
  const [testing, setTesting] = useState(false)
  const [toast, setToast] = useState('')
  const [exportText, setExportText] = useState('')
  const [defaultKey, setDefaultKey] = useState('')
  const [defaultTestMsg, setDefaultTestMsg] = useState('')
  const backupInputRef = useRef<HTMLInputElement>(null)
  const docInputRef = useRef<HTMLInputElement>(null)
  const exportRef = useRef<HTMLTextAreaElement>(null)

  async function reload() {
    const [ps, id, ts, pf] = await Promise.all([
      getProviders(), getActiveProviderId(), getTargets(), getProfile(),
    ])
    setProviders(ps)
    setActiveId(id)
    setTargets(ts)
    setProfile(pf)
  }
  useEffect(() => { void reload() }, [])

  function flash(msg: string) {
    setToast(msg)
    window.setTimeout(() => setToast(''), 2200)
  }

  async function selectProvider(id: string) {
    await setActiveProviderId(id)
    setActiveId(id)
    flash('已切换到该模型')
  }

  function resetModelState() {
    setModelOptions([])
    setModelsMsg('')
    setModelsError('')
  }

  function startAdd() {
    const blank: ProviderConfig = { id: uid(), name: '', apiFormat: 'anthropic', baseUrl: '', apiKey: '', model: '' }
    setEditing(applyPreset(blank, 'commandcode'))
    setPreset('commandcode')
    setEditingIsNew(true)
    setTestMsg('')
    setHeadersText('')
    setHeadersError('')
    resetModelState()
  }

  function startEdit(p: ProviderConfig) {
    setEditing({ ...p })
    setEditingIsNew(false)
    setTestMsg('')
    setPreset(detectPreset(p))
    setHeadersText(formatExtraHeaders(p.extraHeaders))
    setHeadersError('')
    resetModelState()
  }

  function choosePreset(key: PresetKey) {
    if (!editing) return
    setPreset(key)
    setEditing(applyPreset(editing, key))
    setTestMsg('')
    resetModelState()
  }

  function readHeaders(): Record<string, string> | undefined | null {
    const { headers, error } = parseExtraHeaders(headersText)
    if (error) {
      setHeadersError(error)
      return null
    }
    setHeadersError('')
    return Object.keys(headers).length > 0 ? headers : undefined
  }

  function withHeaders(p: ProviderConfig, headers: Record<string, string> | undefined): ProviderConfig {
    const next = { ...p }
    if (headers) next.extraHeaders = headers
    else delete next.extraHeaders
    return next
  }

  async function saveEditing() {
    if (!editing) return
    if (!editing.name.trim()) return flash('请填写名称')
    if (!editing.baseUrl.trim()) return flash('请填写接口地址')
    if (!editing.model.trim()) return flash('请填写模型名')
    const headers = readHeaders()
    if (headers === null) return
    const nextEditing = withHeaders(editing, headers)
    const next = editingIsNew ? [...providers, nextEditing] : providers.map((p) => (p.id === nextEditing.id ? nextEditing : p))
    await saveProviders(next)
    setEditing(null)
    setHeadersError('')
    resetModelState()
    await reload()
    flash('已保存')
  }

  async function testEditing() {
    if (!editing) return
    const headers = readHeaders()
    if (headers === null) return
    setTesting(true)
    setTestMsg('')
    const r = await testConnection(withHeaders(editing, headers))
    setTestMsg(r.message)
    setTesting(false)
  }

  async function loadModels() {
    if (!editing) return
    const key = editing.apiKey.trim()
    if (!key) {
      flash('请先填写 API 密钥')
      return
    }
    const headers = readHeaders()
    if (headers === null) return
    setFetchingModels(true)
    setModelsMsg('')
    setModelsError('')
    setModelOptions([])
    try {
      const list = await fetchCommandCodeModels(editing.baseUrl, key, headers)
      setModelOptions(list)
      setModelsMsg(`已获取 ${list.length} 个模型`)
    } catch (e) {
      setModelsError(`获取模型列表失败：${e instanceof Error ? e.message : '未知错误'}`)
    } finally {
      setFetchingModels(false)
    }
  }

  function chooseModel(id: string) {
    if (!editing || !id) return
    const m = modelOptions.find((x) => x.id === id)
    if (!m || !isModelSupported(m.endpoints)) return
    const fmt = formatForEndpoints(m.endpoints)
    setEditing({ ...editing, model: id, ...(fmt ? { apiFormat: fmt } : {}) })
  }

  async function deleteProvider(p: ProviderConfig) {
    if (!window.confirm(`确定删除模型配置「${p.name}」吗？`)) return
    const next = providers.filter((x) => x.id !== p.id)
    await saveProviders(next)
    if (activeId === p.id) await setActiveProviderId('chh')
    await reload()
    flash('已删除')
  }

  async function runTest(p: ProviderConfig) {
    setTesting(true)
    setTestMsg('')
    const r = await testConnection(p)
    setTestMsg(r.message)
    setTesting(false)
  }

  async function saveTargetsForm() {
    if (!targets) return
    const { kcalMin, kcalMax, proteinMin, proteinMax } = targets
    if (![kcalMin, kcalMax, proteinMin, proteinMax].every((n) => Number.isFinite(n) && n > 0)) return flash('请填写有效的数字')
    if (kcalMin > kcalMax || proteinMin > proteinMax) return flash('下限不能大于上限')
    await saveTargets(targets)
    flash('目标已保存')
  }

  async function activateDefault() {
    const key = defaultKey.trim()
    if (!key) return flash('请填写 API 密钥')
    const base = providers.find((p) => p.id === 'chh') ?? { ...DEFAULT_PROVIDERS[0] }
    const nextDefault = { ...base, apiKey: key }
    const next = providers.some((p) => p.id === 'chh')
      ? providers.map((p) => (p.id === 'chh' ? nextDefault : p))
      : [nextDefault, ...providers]
    await saveProviders(next)
    await setActiveProviderId('chh')
    setDefaultKey('')
    const r = await testConnection(nextDefault)
    setDefaultTestMsg(r.message)
    await reload()
    flash(r.ok ? '默认模型已激活' : '已保存密钥，但测试未通过')
  }

  async function saveProfileForm() {
    if (!profile) return
    const { age, heightCm, currentWeightKg, targetWeightKg } = profile
    if (![age, heightCm, currentWeightKg, targetWeightKg].every((n) => Number.isFinite(n) && n > 0)) {
      return flash('请填写有效的年龄、身高和体重')
    }
    if (age < 10 || age > 100 || heightCm < 100 || heightCm > 250 || currentWeightKg < 20 || currentWeightKg > 300) {
      return flash('档案数值看起来不合理，请检查')
    }
    await saveProfile(profile)
    const nextTargets = calcTargets(profile, currentWeightKg)
    await saveTargets(nextTargets)
    setTargets(nextTargets)
    await reload()
    flash('档案已保存，目标已按档案重算（可在下方手动修改）')
  }

  async function handleExport() {
    const json = await exportBackup()
    setExportText(json)
    try {
      const blob = new Blob([json], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `diet-backup-${todayStr()}.json`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch {
      // 部分 Android WebView 不支持 blob 下载，下方文本框仍可复制保存
    }
  }

  async function copyExport() {
    const text = exportText
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
        flash('已复制备份内容')
        return
      }
    } catch {
      /* 回退到 execCommand */
    }
    const ta = exportRef.current
    if (ta) {
      ta.focus()
      ta.select()
      try {
        if (typeof document.execCommand === 'function' && document.execCommand('copy')) {
          flash('已复制备份内容')
          return
        }
      } catch {
        /* ignore */
      }
    }
    flash('复制失败，请长按文本框手动复制')
  }

  async function handleImportBackup(file: File) {
    const text = await file.text()
    if (!window.confirm('导入会覆盖当前所有记录和设置，确定继续吗？')) return
    try {
      const r = await importBackup(text)
      await reload()
      flash(`已导入 ${r.meals} 条饮食、${r.weights} 条体重记录`)
    } catch (e: any) {
      flash(e?.message ?? '导入失败')
    }
  }

  async function handleImportDoc(file: File) {
    const text = await file.text()
    try {
      const r = await importRulesDoc(text)
      await reload()
      flash(`已导入 ${r.weights} 条体重、${r.meals} 条饮食记录`)
    } catch (e: any) {
      flash(e?.message ?? '导入失败')
    }
  }

  const previewBmr = profile ? calcBmr(profile, profile.currentWeightKg || 0) : 0
  const previewTdee = profile ? calcTdee(previewBmr, profile.activityFactor ?? 1.45) : 0
  const suggested = profile ? calcTargets(profile, profile.currentWeightKg || 0) : null
  const defaultProvider = providers.find((p) => p.id === 'chh') ?? DEFAULT_PROVIDERS[0]
  const defaultReady = Boolean(defaultProvider.apiKey.trim())
  const commandCodeEditing = editing ? isCommandCodeProvider(editing) : false

  return (
    <div>
      <h1 className="page-title">设置</h1>

      <section className="card">
        <h2 className="section-title">AI 模型</h2>
        <div className={activeId === 'chh' && defaultReady ? 'provider-card active' : 'provider-card'}>
          <div className="row">
            <div className="grow">
              <div className="provider-name">默认模型{activeId === 'chh' && defaultReady && <span className="badge">当前</span>}</div>
              <div className="muted">{defaultReady ? '已就绪，无需配置' : '首次使用需要激活一次'}</div>
            </div>
          </div>
          {!defaultReady && (
            <div style={{ marginTop: 10 }}>
              <p className="muted" style={{ margin: '0 0 8px' }}>粘贴你的 API 密钥完成激活，之后这里不再显示。</p>
              <div className="row">
                <input
                  className="input grow"
                  type="password"
                  autoComplete="off"
                  aria-label="默认模型 API 密钥"
                  placeholder="粘贴 API 密钥"
                  value={defaultKey}
                  onChange={(e) => setDefaultKey(e.target.value)}
                />
                <button className="btn btn-primary" onClick={() => void activateDefault()}>激活</button>
              </div>
              {defaultTestMsg && <p className="muted test-msg">{defaultTestMsg}</p>}
            </div>
          )}
          {defaultReady && activeId !== 'chh' && (
            <div className="row wrap" style={{ marginTop: 8 }}>
              <button className="btn btn-primary" onClick={() => selectProvider('chh')}>用回默认模型</button>
            </div>
          )}
        </div>
        {providers.filter((p) => p.id !== 'chh').map((p) => (
          <div key={p.id} className={p.id === activeId ? 'provider-card active' : 'provider-card'}>
            <div className="row">
              <div className="grow">
                <div className="provider-name">{p.name || '未命名'}{p.id === activeId && <span className="badge">当前</span>}</div>
                <div className="muted">{p.model} · {p.apiFormat === 'openai' ? 'OpenAI 兼容' : 'Anthropic 兼容'}</div>
                <div className="muted ellipsis">{p.baseUrl}</div>
              </div>
            </div>
            <div className="row wrap" style={{ marginTop: 8 }}>
              {p.id !== activeId && <button className="btn btn-primary" onClick={() => selectProvider(p.id)}>设为当前</button>}
              <button className="btn" disabled={testing} onClick={() => runTest(p)}>测试连接</button>
              <button className="btn" onClick={() => startEdit(p)}>编辑</button>
              <button className="btn btn-danger" onClick={() => deleteProvider(p)}>删除</button>
            </div>
          </div>
        ))}
        {testMsg && !editing && <p className="muted test-msg">{testMsg}</p>}
        <button className="btn" onClick={startAdd}>＋ 新增模型</button>

        {editing && (
          <div className="edit-box">
            <h3 className="section-title">{editingIsNew ? '新增模型' : '编辑模型'}</h3>
            <div className="row wrap" style={{ marginBottom: 10 }}>
              {PROVIDER_PRESETS.map((pre) => (
                <button
                  key={pre.key}
                  type="button"
                  className={preset === pre.key ? 'btn small btn-primary' : 'btn small'}
                  onClick={() => choosePreset(pre.key)}
                >
                  {pre.label}
                </button>
              ))}
            </div>
            {commandCodeEditing && (
              <p className="muted">自动附带 CommandCode-Session-Id 会话头；密钥可在 Command Code Studio 创建。</p>
            )}
            <label className="field-label">名称<input className="input" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} /></label>
            <label className="field-label">接口格式
              <select
                value={editing.apiFormat}
                onChange={(e) => setEditing({ ...editing, apiFormat: e.target.value as ProviderConfig['apiFormat'] })}
              >
                <option value="anthropic">Anthropic 兼容（chh / Anthropic 官方）</option>
                <option value="openai">OpenAI 兼容（DeepSeek 官方等）</option>
              </select>
            </label>
            <label className="field-label">接口地址<input className="input" value={editing.baseUrl} onChange={(e) => setEditing({ ...editing, baseUrl: e.target.value })} /></label>
            <label className="field-label">API 密钥<input className="input" type="password" autoComplete="off" value={editing.apiKey} onChange={(e) => setEditing({ ...editing, apiKey: e.target.value })} /></label>
            <label className="field-label">模型名
              <input className="input" list="model-suggestions" value={editing.model} onChange={(e) => setEditing({ ...editing, model: e.target.value })} />
            </label>
            <datalist id="model-suggestions">
              {MODEL_SUGGESTIONS.map((m) => <option key={m} value={m} />)}
            </datalist>
            {commandCodeEditing && (
              <div style={{ marginTop: 8 }}>
                <div className="row wrap">
                  <button type="button" className="btn small" disabled={fetchingModels} onClick={() => void loadModels()}>
                    {fetchingModels ? '获取中…' : '获取模型列表'}
                  </button>
                </div>
                {modelsError && <p className="error-text">{modelsError}</p>}
                {modelsMsg && <p className="muted test-msg">{modelsMsg}</p>}
                {modelOptions.length > 0 && (
                  <label className="field-label">选择模型
                    <select aria-label="选择 Command Code 模型" value="" onChange={(e) => chooseModel(e.target.value)}>
                      <option value="">从列表选择模型</option>
                      {modelOptions.map((m) => {
                        const ok = isModelSupported(m.endpoints)
                        return <option key={m.id} value={m.id} disabled={!ok}>{ok ? m.id : `${m.id}（当前不支持此接口）`}</option>
                      })}
                    </select>
                  </label>
                )}
              </div>
            )}
            <details style={{ marginTop: 10 }}>
              <summary className="muted">高级设置（自定义请求头）</summary>
              <label className="field-label">自定义请求头
                <textarea className="input" aria-label="自定义请求头" rows={3} placeholder="Name: value" value={headersText} onChange={(e) => setHeadersText(e.target.value)} />
              </label>
            </details>
            {headersError && <p className="error-text">{headersError}</p>}
            {testMsg && <p className="muted test-msg">{testMsg}</p>}
            <div className="row" style={{ marginTop: 10 }}>
              <button className="btn" disabled={testing} onClick={() => void testEditing()}>测试</button>
              <button className="btn grow" onClick={() => { setEditing(null); setTestMsg(''); setHeadersError('') }}>取消</button>
              <button className="btn btn-primary grow" onClick={saveEditing}>保存</button>
            </div>
          </div>
        )}
      </section>

      {profile && (
        <section className="card">
          <h2 className="section-title">个人档案</h2>
          <p className="muted">档案会用来生成顾问规则里的通用模板，并自动计算营养目标；记录中的最新标准晨称体重会优先于这里填写的当前体重。</p>
          <div className="row">
            <label className="field-label grow">性别
              <select value={profile.sex} onChange={(e) => setProfile({ ...profile, sex: e.target.value as 'male' | 'female' })}>
                <option value="male">男</option>
                <option value="female">女</option>
              </select>
            </label>
            <label className="field-label grow">年龄<input className="input" type="number" value={profile.age} onChange={(e) => setProfile({ ...profile, age: Number(e.target.value) })} /></label>
          </div>
          <div className="row">
            <label className="field-label grow">身高（cm）<input className="input" type="number" value={profile.heightCm} onChange={(e) => setProfile({ ...profile, heightCm: Number(e.target.value) })} /></label>
            <label className="field-label grow">当前体重（kg）<input className="input" type="number" step="0.05" value={profile.currentWeightKg} onChange={(e) => setProfile({ ...profile, currentWeightKg: Number(e.target.value) })} /></label>
          </div>
          <div className="row">
            <label className="field-label grow">目标体重（kg）<input className="input" type="number" step="0.5" value={profile.targetWeightKg} onChange={(e) => setProfile({ ...profile, targetWeightKg: Number(e.target.value) })} /></label>
            <label className="field-label grow">腰围目标（cm）<input className="input" type="number" value={profile.waistTargetCm ?? ''} onChange={(e) => setProfile({ ...profile, waistTargetCm: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>
          </div>
          <div className="row">
            <label className="field-label grow">每日预算（元）<input className="input" type="number" value={profile.budgetYuan ?? ''} onChange={(e) => setProfile({ ...profile, budgetYuan: e.target.value === '' ? undefined : Number(e.target.value) })} /></label>
            <label className="field-label grow">食量
              <select value={profile.appetite ?? 'normal'} onChange={(e) => setProfile({ ...profile, appetite: e.target.value as Profile['appetite'] })}>
                <option value="small">小</option>
                <option value="normal">正常</option>
                <option value="large">偏大</option>
              </select>
            </label>
          </div>
          <div className="row">
            <label className="field-label grow">所在地区<input className="input" value={profile.region ?? ''} onChange={(e) => setProfile({ ...profile, region: e.target.value })} /></label>
            <label className="field-label grow">当前季节<input className="input" value={profile.season ?? ''} onChange={(e) => setProfile({ ...profile, season: e.target.value })} /></label>
          </div>
          <div className="row">
            <label className="field-label grow">身份<input className="input" value={profile.identity ?? ''} onChange={(e) => setProfile({ ...profile, identity: e.target.value })} placeholder="学生 / 上班族" /></label>
            <label className="field-label grow">活动系数<input className="input" type="number" step="0.05" value={profile.activityFactor ?? 1.45} onChange={(e) => setProfile({ ...profile, activityFactor: Number(e.target.value) })} /></label>
          </div>
          <label className="field-label">饮食方式
            <input className="input" value={profile.dietStyle ?? ''} onChange={(e) => setProfile({ ...profile, dietStyle: e.target.value })} />
          </label>
          <label className="field-label">忌口 / 不吃的食物
            <input className="input" value={profile.dislikes ?? ''} onChange={(e) => setProfile({ ...profile, dislikes: e.target.value })} placeholder="例如：不吃香菜、不喝牛奶" />
          </label>
          <label className="field-label">口味偏好
            <input className="input" value={profile.preferences ?? ''} onChange={(e) => setProfile({ ...profile, preferences: e.target.value })} placeholder="例如：偏辣、爱喝汤" />
          </label>
          <label className="field-label">其他要求
            <input className="input" value={profile.extraNotes ?? ''} onChange={(e) => setProfile({ ...profile, extraNotes: e.target.value })} placeholder="例如：晚上十点后不吃东西" />
          </label>
          <p className="muted test-msg">
            按当前体重估算：BMR 约 {previewBmr} kcal · TDEE 约 {previewTdee} kcal · 建议目标 {suggested?.kcalMin}–{suggested?.kcalMax} kcal、蛋白 {suggested?.proteinMin}–{suggested?.proteinMax} g
          </p>
          <p className="muted">保存后系统会自动根据以上信息生成顾问规则，无需手动编辑文档。</p>
          <button className="btn btn-primary" onClick={saveProfileForm}>保存档案并重算目标</button>
        </section>
      )}

      {targets && (
        <section className="card">
          <h2 className="section-title">每日目标</h2>
          <div className="row">
            <label className="field-label grow">热量下限<input className="input" type="number" value={targets.kcalMin} onChange={(e) => setTargets({ ...targets, kcalMin: Number(e.target.value) })} /></label>
            <label className="field-label grow">热量上限<input className="input" type="number" value={targets.kcalMax} onChange={(e) => setTargets({ ...targets, kcalMax: Number(e.target.value) })} /></label>
          </div>
          <div className="row">
            <label className="field-label grow">蛋白下限（g）<input className="input" type="number" value={targets.proteinMin} onChange={(e) => setTargets({ ...targets, proteinMin: Number(e.target.value) })} /></label>
            <label className="field-label grow">蛋白上限（g）<input className="input" type="number" value={targets.proteinMax} onChange={(e) => setTargets({ ...targets, proteinMax: Number(e.target.value) })} /></label>
          </div>
          <button className="btn btn-primary" onClick={saveTargetsForm}>保存目标</button>
        </section>
      )}

      <section className="card">
        <h2 className="section-title">数据</h2>
        <div className="row wrap">
          <button className="btn" onClick={handleExport}>导出备份（JSON）</button>
          <button className="btn" onClick={() => backupInputRef.current?.click()}>导入备份</button>
          <button className="btn" onClick={() => docInputRef.current?.click()}>导入职责说明历史记录</button>
        </div>
        <input ref={backupInputRef} type="file" accept=".json,application/json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleImportBackup(f); e.target.value = '' }} />
        <input ref={docInputRef} type="file" accept=".md,text/markdown,text/plain" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleImportDoc(f); e.target.value = '' }} />
        <p className="muted">备份包含全部记录、模型配置与设置（含密钥），请妥善保管。</p>
        {exportText && (
          <div className="export-panel" style={{ marginTop: 10 }}>
            <p className="muted">如果没有自动下载（安卓应用内可能如此），请复制下面的备份内容，保存到备忘录或文件里。</p>
            <textarea
              ref={exportRef}
              className="input export-text"
              readOnly
              rows={6}
              value={exportText}
              aria-label="备份内容"
              onFocus={(e) => e.currentTarget.select()}
            />
            <div className="row" style={{ marginTop: 8 }}>
              <button className="btn btn-primary grow" onClick={() => void copyExport()}>复制</button>
              <button className="btn grow" onClick={() => setExportText('')}>关闭</button>
            </div>
          </div>
        )}
      </section>

      <section className="card">
        <h2 className="section-title">关于</h2>
        <p className="muted">减脂饮食顾问 v1.1.0 · 数据全部保存在本机</p>
        <details style={{ marginTop: 6 }}>
          <summary className="muted">1.1 版本更新内容</summary>
          <ul className="muted" style={{ paddingLeft: 18, margin: '6px 0 0', lineHeight: 1.9 }}>
            <li>接入默认模型即可用，无需手动配置密钥</li>
            <li>新增 OpenAI 兼容接口与 Anthropic 官方预设，可随时更换模型</li>
            <li>对话流式输出，并实时展示思考过程</li>
            <li>顾问规则改为由个人档案自动生成</li>
            <li>全新界面；体重记录可编辑，日期可直接选择</li>
          </ul>
        </details>
      </section>

      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
