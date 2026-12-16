// 测试夹具：bridge 插件「本机模型」写进 plugin-providers.json 的那一条（形状照 bridge 的施工契约第 1 节与
// modules/dimensio/server/runtime/plugin-providers.mjs：takeover:"local"，型号带 local / loaded / aliases，档位走 chat_template_kwargs）。
// 测旧会话接管、子 agent 阶梯、请求头、评测臂与路由特征基准时用；地址默认是个不会有人监听的端口，要真发请求的测试传假服务的地址。
import fs from "node:fs";
import path from "node:path";

export const LOCAL_PLUGIN_ID = "custom-10ca1e00";

const qwenEfforts = [
  { id: "off", name: "关闭", value: { chat_template_kwargs: { enable_thinking: false } } },
  { id: "low", name: "low", value: { chat_template_kwargs: { reasoning_effort: "low" } } },
  { id: "medium", name: "medium", value: { chat_template_kwargs: { reasoning_effort: "medium" } } },
  { id: "xhigh", name: "xhigh", value: { chat_template_kwargs: { reasoning_effort: "xhigh" } } },
];

export interface LocalPluginModel {
  id: string;
  label?: string;
  loaded?: boolean;
  aliases?: string[];
  vision?: boolean;
  effortDefault?: string;
}

/** 插件登记的四个迁移来的型号（Qwen 27B 已加载，Strata 三个没加载；strata-orca 是官方 IQ3_S 的旧 id）。 */
export const LOCAL_PLUGIN_MODELS: LocalPluginModel[] = [
  { id: "qwen3.8-27b", label: "Qwen3.8 27B", loaded: true, vision: true, effortDefault: "xhigh" },
  { id: "strata-flash-iq3s", label: "Strata · 官方 IQ3_S", loaded: false, aliases: ["strata-orca"], effortDefault: "medium" },
  { id: "strata-orca-iq3xxs", label: "Strata · Orca 无审查 IQ3_XXS", loaded: false, effortDefault: "medium" },
  { id: "strata-flash-nvfp4", label: "Strata · NVIDIA NVFP4（QAD）", loaded: false, effortDefault: "medium" },
];

export function localPluginProvider({
  baseUrl = "http://127.0.0.1:9/v1",
  models = LOCAL_PLUGIN_MODELS,
  takeover = true,
  apiKey = "FAKE-local-models-key",
}: { baseUrl?: string; models?: LocalPluginModel[]; takeover?: boolean; apiKey?: string } = {}) {
  const modelSpecs = models.map((m) => ({
    id: m.id,
    label: m.label ?? m.id,
    enabled: true,
    kind: "chat",
    contextWindow: 131_072,
    maxOutput: 32_768,
    vision: m.vision ?? false,
    thinking: "effort",
    efforts: qwenEfforts,
    effortField: "",
    effortDefault: m.effortDefault ?? "xhigh",
    alwaysThinks: false,
    cacheTtl: 0,
    local: true,
    loaded: m.loaded ?? true,
    ...(m.aliases ? { aliases: m.aliases } : {}),
    source: { contextWindow: "user", maxOutput: "user", vision: "user", thinking: "user" },
  }));
  return {
    id: LOCAL_PLUGIN_ID,
    name: "本机模型",
    baseUrl,
    protocol: "openai",
    authStyle: "bearer",
    headers: [],
    models: modelSpecs.map((m) => m.id),
    modelSpecs,
    defaultModel: models[0]?.id ?? "",
    createdAt: 0,
    plugin: { id: "local-models", name: "本机模型", sid: "default" },
    apiKey,
    ...(takeover ? { takeover: "local" } : {}),
  };
}

/** 写一份只有本机模型插件那一条的 plugin-providers.json（dir = 自定义服务目录）。返回文件路径。 */
export function writeLocalPlugin(dir: string, opts: Parameters<typeof localPluginProvider>[0] = {}): string {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "plugin-providers.json");
  fs.writeFileSync(file, JSON.stringify({ v: 2, providers: [localPluginProvider(opts)] }, null, 2) + "\n");
  return file;
}
