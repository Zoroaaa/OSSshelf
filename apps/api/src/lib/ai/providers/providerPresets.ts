/**
 * providerPresets.ts — AI 供应商预设目录
 *
 * 预设目录与 models.dev 元数据已上收到 @socle/catalog（单一事实源），
 * 这里只做转发，避免 OSSshelf 与 Socle 维护两份会漂移的预设。
 */
export {
  PROVIDER_PRESETS,
  WORKERS_AI_PRESET,
  asProviderProtocol,
  getProviderPreset,
  getReferenceProviderPresets,
  isPresetProtocol,
  presetLogoUrl,
  presetThinkingConfigJson,
  type AiProtocol,
  type AiProviderKind,
  type ProviderPreset,
  type ProviderThinkingConfig,
} from '@socle/catalog';
