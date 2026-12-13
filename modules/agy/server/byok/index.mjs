// agy 外接模型（模型中心等勾给 agy 的模型服务）统一导出：目录（catalog）、请求翻译（request / response / call）、
// 上游代理里的入口（serve）、思考块的签名（signature）、目录变了重启进程（watch）。

export {
  BYOK_PREFIX,
  SCOPES,
  SPEED_TIERS,
  byokIdOf,
  byokSpeedIdOf,
  byokModels,
  resolveByok,
  looksByok,
  byokSignature,
  byokFallbackModels,
  variantsOf,
  patchModelCatalog,
} from './catalog.mjs';

export { serveByok } from './serve.mjs';
export { scrubForGoogle, encodeThinking, decodeThinking, SIG_MARK } from './signature.mjs';
export { toAnthropic, toJsonSchema } from './request.mjs';
export { CcpaStream, aggregateChunks } from './response.mjs';
export { startByokWatch, noteCatalogServed } from './watch.mjs';
