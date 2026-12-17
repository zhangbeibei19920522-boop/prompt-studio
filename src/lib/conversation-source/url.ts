import type { ConversationSourceEnvironment } from '@/types/database'

export const DEFAULT_CONVERSATION_SOURCE_ENVIRONMENT: ConversationSourceEnvironment = 'prod'

export function normalizeConversationSourceEnvironment(
  value: unknown,
  fallback: ConversationSourceEnvironment = DEFAULT_CONVERSATION_SOURCE_ENVIRONMENT,
): ConversationSourceEnvironment {
  return value === 'stg' || value === 'prod' ? value : fallback
}

function normalizeConversationSourceCustomer(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export function buildConversationSourceApiUrl(
  environment: ConversationSourceEnvironment,
  customerKey?: string,
): string {
  const normalizedEnvironment = normalizeConversationSourceEnvironment(environment)
  const normalizedCustomer = normalizeConversationSourceCustomer(customerKey)
  const envOverride = normalizedEnvironment === 'stg'
    ? process.env.PROMPT_OPTIMIZER_CONVERSATION_STG_API_URL
    : process.env.PROMPT_OPTIMIZER_CONVERSATION_PROD_API_URL
  if (envOverride?.trim()) return envOverride.trim()

  const template = process.env.PROMPT_OPTIMIZER_CONVERSATION_API_URL_TEMPLATE?.trim()
  if (template) {
    return template
      .replace(/\{env\}/g, normalizedEnvironment)
      .replace(/\{customer\}/g, encodeURIComponent(normalizedCustomer))
  }

  if (normalizedEnvironment === 'stg') {
    return 'http://customer-portal-backend.stg/dataapi/getConversations'
  }

  return 'https://customer-portal-backend.prod.cicadaspeech.net/dataapi/getConversations'
}

export function buildConversationRecordApiUrl(
  environment: ConversationSourceEnvironment,
): string {
  const normalizedEnvironment = normalizeConversationSourceEnvironment(environment)
  const envOverride = normalizedEnvironment === 'stg'
    ? process.env.PROMPT_OPTIMIZER_CONVERSATION_RECORD_STG_API_URL
    : process.env.PROMPT_OPTIMIZER_CONVERSATION_RECORD_PROD_API_URL
  if (envOverride?.trim()) return envOverride.trim()

  const template = process.env.PROMPT_OPTIMIZER_CONVERSATION_RECORD_API_URL_TEMPLATE?.trim()
  if (template) {
    return template.replace(/\{env\}/g, normalizedEnvironment)
  }

  if (normalizedEnvironment === 'stg') {
    return 'http://customer-portal-backend.stg/dataapi/wumart_conversation_record'
  }

  return 'https://customer-portal-backend.prod.cicadaspeech.net/dataapi/wumart_conversation_record'
}

export function buildConversationInfoApiUrl(
  environment: ConversationSourceEnvironment,
): string {
  const normalizedEnvironment = normalizeConversationSourceEnvironment(environment)
  const envOverride = normalizedEnvironment === 'stg'
    ? process.env.PROMPT_OPTIMIZER_CONVERSATION_INFO_STG_API_URL
    : process.env.PROMPT_OPTIMIZER_CONVERSATION_INFO_PROD_API_URL
  if (envOverride?.trim()) return envOverride.trim()

  const template = process.env.PROMPT_OPTIMIZER_CONVERSATION_INFO_API_URL_TEMPLATE?.trim()
  if (template) {
    return template.replace(/\{env\}/g, normalizedEnvironment)
  }

  if (normalizedEnvironment === 'stg') {
    return 'http://customer-portal-backend.stg/dataapi/getConversationInfo'
  }

  return 'https://customer-portal-backend.prod.cicadaspeech.net/dataapi/getConversationInfo'
}

export function buildConversationSourceCustomerCategoryUrl(
  environment: ConversationSourceEnvironment,
): string {
  const normalizedEnvironment = normalizeConversationSourceEnvironment(environment)
  const envOverride = normalizedEnvironment === 'stg'
    ? process.env.PROMPT_OPTIMIZER_CONVERSATION_STG_CUSTOMER_URL
    : process.env.PROMPT_OPTIMIZER_CONVERSATION_PROD_CUSTOMER_URL
  if (envOverride?.trim()) return envOverride.trim()

  const template = process.env.PROMPT_OPTIMIZER_CONVERSATION_CUSTOMER_URL_TEMPLATE?.trim()
  if (template) {
    return template.replace(/\{env\}/g, normalizedEnvironment)
  }

  if (normalizedEnvironment === 'stg') {
    return 'http://customer-portal-backend.stg.svc.cluster.local/user/info/category_no_permission/'
  }

  return 'http://customer-portal-backend.default.svc.cluster.local/user/info/category_no_permission/'
}
