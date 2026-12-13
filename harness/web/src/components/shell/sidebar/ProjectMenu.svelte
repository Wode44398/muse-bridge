<script lang="ts">
  // 项目行的操作菜单（行尾 ⋯ / 桌面右键）。动作由外面给：它们要改侧栏自己的状态（就地改名、收起菜单）。
  import { app, canRenameProject, type ProjectMeta } from "../../../lib/state.svelte.ts";
  import Popover from "../../ui/Popover.svelte";
  import MenuItem from "../../ui/MenuItem.svelte";
  import MenuSep from "../../ui/MenuSep.svelte";
  import { t } from "../../../lib/i18n.ts";
  // 协作空间那一项（全 agent 协作）：嵌在 bridge 里时由宿主给状态（lib/collab-host.svelte.ts）；独立运行、协作没开、旧宿主都没有这一项
  import { collabHost } from "../../../lib/collab-host.svelte.ts";

  let {
    anchor,
    target,
    onclose,
    onnew,
    onrename,
    ontogglepin,
    onmemory,
    onhide,
    oncollab,
  }: {
    anchor: HTMLElement;
    target: ProjectMeta;
    onclose: () => void;
    onnew: () => void;
    onrename: () => void;
    ontogglepin: () => void;
    onmemory: () => void;
    onhide: () => void;
    oncollab: () => void;
  } = $props();

  // 这个项目此刻是「设为 / 取消 / 加入」哪一种（跟着协作总览变）
  const sw = $derived(target.exists ? (collabHost.h?.spaceSwitch?.("dimensio", { id: target.id, path: target.path, name: target.name }) ?? null) : null);
  const swLabel = $derived(!sw ? "" : sw.state === "on" ? t("取消协作空间") : sw.state === "out" ? t("加入协作空间") : t("设为协作空间"));
  // 第二行：还没设时说一句它是什么；作用在上级目录那个协作空间上时写明是哪一个
  const swNote = $derived(
    !sw ? "" : sw.state === "off" ? t("各 agent 在这个文件夹里共用记忆、互相派发") : sw.own ? "" : t("位于协作空间「{name}」内", { name: sw.name }),
  );
</script>

<Popover {anchor} {onclose} prefer="down" align="end" minWidth={216}>
  <MenuItem icon="edit" label={t("在这个项目里新建对话")} disabled={!target.exists} onclick={onnew} />
  {#if canRenameProject()}
    <MenuItem icon="rename" label={t("重命名")} onclick={onrename} />
  {/if}
  <MenuItem icon={target.pinned ? "pinOff" : "pin"} label={target.pinned ? t("取消置顶") : t("置顶项目")} onclick={ontogglepin} />
  {#if app.compat?.caps?.includes("memory")}
    <MenuItem icon="memory" label={t("项目记忆")} onclick={onmemory} />
  {/if}
  {#if sw}
    <MenuItem icon={sw.state === "on" ? "collabOff" : "collab"} label={swLabel} description={swNote || undefined} disabled={sw.busy} onclick={oncollab} />
  {/if}
  <MenuSep />
  <MenuItem icon="eyeOff" label={t("隐藏项目")} description={t("只是不在侧栏显示，文件夹和历史对话都不会删除")} onclick={onhide} />
</Popover>
