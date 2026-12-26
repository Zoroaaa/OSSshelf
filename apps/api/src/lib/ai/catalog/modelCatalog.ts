/**
 * modelCatalog.ts — models.dev 快照查询与能力派生
 *
 * 查询函数与内置快照已上收到 @socle/catalog，这里只做转发。
 */
export {
  getModelsDevProvider,
  lookupModelMeta,
  lookupModelMetaInProvider,
  manualMetadata,
  metadataFromProviderMeta,
  metadataFromProviderResponse,
  resolveModelMetadata,
  resolveModelMetadataFromProvider,
  type ModelMetadata,
} from '@socle/catalog';
