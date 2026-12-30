export type MealType = 'breakfast' | 'lunch' | 'dinner' | 'snack'

export type MealItem = {
  name: string
  kcal: number | null
  protein: number | null
  note?: string
}

export type Meal = {
  id: string
  date: string
  mealType: MealType
  items: MealItem[]
  kcal: number | null
  protein: number | null
  note: string
  source: 'ai' | 'manual'
  createdAt: number
}

export type Weight = {
  id: string
  date: string
  kg: number
  standard: boolean
  note: string
  createdAt: number
}

export type MealRecordDraft = {
  type: 'meal'
  date: string
  mealType: MealType
  items: MealItem[]
  kcal: number | null
  protein: number | null
  note?: string
}

export type WeightRecordDraft = {
  type: 'weight'
  date: string
  kg: number
  standard?: boolean
  note?: string
}

export type RecordDraft = MealRecordDraft | WeightRecordDraft

export type ProviderConfig = {
  id: string
  name: string
  apiFormat: 'anthropic' | 'openai'
  baseUrl: string
  apiKey: string
  model: string
  extraHeaders?: Record<string, string>
}

export type Targets = {
  kcalMin: number
  kcalMax: number
  proteinMin: number
  proteinMax: number
}

export type Profile = {
  sex: 'male' | 'female'
  age: number
  heightCm: number
  currentWeightKg: number
  targetWeightKg: number
  waistTargetCm?: number
  budgetYuan?: number
  region?: string
  season?: string
  identity?: string
  dietStyle?: string
  appetite?: 'small' | 'normal' | 'large'
  activityFactor?: number
  dislikes?: string
  preferences?: string
  extraNotes?: string
}

export type ChatUserMessage = {
  role: 'user'
  text: string
  images?: string[]
  time: number
}

export type ChatAssistantMessage = {
  role: 'assistant'
  text: string
  time: number
  isError?: boolean
  thinking?: string
  pendingRecord?: RecordDraft
  recordStatus?: 'pending' | 'confirmed' | 'ignored'
}

export type ChatMessage = ChatUserMessage | ChatAssistantMessage

export type ChatDoc = {
  id: 'current'
  messages: ChatMessage[]
  sessionId?: string
}
