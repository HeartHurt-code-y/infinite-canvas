import { useId, type SVGProps } from "react";
import { preload } from "react-dom";
import type { DesktopPluginBrandIcon } from "./DesktopHomePluginCatalog";

interface IconProps extends SVGProps<SVGSVGElement> {
  readonly size?: number;
}

/** 原版 LibTV Desktop `icon-upload` (20x20)。 */
export function ComposerUploadMenuIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        d="M16.88 11.67c.34 0 .62.28.62.62v2.09c0 1.72-1.4 3.12-3.12 3.12H5.62a3.1 3.1 0 0 1-3.12-3.12v-2.09a.62.62 0 1 1 1.25 0v2.09c0 1.03.84 1.87 1.88 1.87h8.75c1.03 0 1.87-.84 1.87-1.87v-2.09c0-.34.28-.62.63-.62M10.42 2.5q.25 0 .44.18l2.92 2.92a.62.62 0 1 1-.89.88l-1.85-1.85v7.87a.63.63 0 0 1-1.25 0V4.63L7.94 6.48a.62.62 0 1 1-.88-.88l2.91-2.92a.6.6 0 0 1 .45-.18"
        fill="currentColor"
        fillOpacity=".9"
      />
    </svg>
  );
}

/** 原版 LibTV Desktop `icon-assets-new` (24x24)。 */
export function ComposerAssetLibraryMenuIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        d="M19.5 7.75c0-.69-.56-1.25-1.25-1.25H17V10h2.5zm-16 9.5c0 1.24 1 2.25 2.25 2.25h12.5c1.24 0 2.25-1 2.25-2.25v-5.5a.25.25 0 0 0-.25-.25h-7.26c-1 0-1.95-.4-2.65-1.1L9.1 9.16c-.42-.42-1-.66-1.6-.66H3.76a.25.25 0 0 0-.25.25zM21 10.17c.6.28 1 .88 1 1.58v5.5A3.75 3.75 0 0 1 18.25 21H5.75A3.75 3.75 0 0 1 2 17.25v-8.5c0-.7.4-1.3 1-1.58V5.75A2.75 2.75 0 0 1 5.75 3h8.5c1.26 0 2.32.85 2.64 2h1.36A2.75 2.75 0 0 1 21 7.75zM4.5 7h3c1 0 1.96.4 2.66 1.1l1.24 1.24c.42.42 1 .66 1.6.66h2.5V5.75c0-.69-.56-1.25-1.25-1.25h-8.5c-.69 0-1.25.56-1.25 1.25z"
        fill="currentColor"
      />
    </svg>
  );
}

/** 原版 LibTV Desktop `agent-skill` (20x20)。 */
export function ComposerSkillMenuIcon({ size = 20, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        d="M16.04 2.5a2.3 2.3 0 0 1 2.3 2.3v1.24a2.3 2.3 0 0 1-2.3 2.3H15v6.87a2.3 2.3 0 0 1-2.29 2.29h-7.9a2.3 2.3 0 0 1-2.31-2.32v-.39a2.3 2.3 0 0 1 2.3-2.29H5V4.79A2.3 2.3 0 0 1 7.3 2.5zM4.8 13.75c-.57 0-1.04.47-1.04 1.04v.4a1.07 1.07 0 0 0 1.07 1.06h5.85a2 2 0 0 1-.25-1.04v-.42c0-.57-.47-1.04-1.04-1.04zm2.5-10q-.43 0-.73.3-.3.31-.31.74v7.71h3.13a2.3 2.3 0 0 1 2.29 2.3v.41a1.04 1.04 0 0 0 2.08 0V4.79q0-.55.25-1.04zm2.92 4.58a.62.62 0 1 1 0 1.25H8.96a.62.62 0 1 1 0-1.25zm.83-2.5a.63.63 0 0 1 0 1.25H8.96a.62.62 0 1 1 0-1.25zm5-2.08A1.04 1.04 0 0 0 15 4.79v2.3h1.04c.58 0 1.04-.47 1.04-1.05V4.8c0-.56-.48-1.04-1.04-1.04"
        fill="currentColor"
        fillOpacity=".9"
      />
    </svg>
  );
}

/** 原版 LibTV Desktop `agent-mcp-settings` (20x20)。 */
export function ComposerManagePluginsMenuIcon({ size = 20, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        d="M16.7 7.52c0-.73-.38-1.4-1.01-1.77l-4.67-2.69a2 2 0 0 0-2.04 0l-4.67 2.7A2 2 0 0 0 3.3 7.51v4.92c0 .73.4 1.4 1.02 1.77l4.67 2.68c.63.37 1.4.37 2.04 0l4.67-2.68a2 2 0 0 0 1.02-1.77zm-4.44 2.46a2.26 2.26 0 1 0-4.52 0 2.26 2.26 0 0 0 4.52 0m1.25 0a3.51 3.51 0 1 1-7.02 0 3.51 3.51 0 0 1 7.02 0m4.45 2.46a3.3 3.3 0 0 1-1.65 2.85l-4.67 2.69a3.3 3.3 0 0 1-3.28 0l-4.67-2.7a3.3 3.3 0 0 1-1.65-2.84V7.52A3.3 3.3 0 0 1 3.7 4.67l4.67-2.69a3.3 3.3 0 0 1 3.28 0l4.67 2.69a3.3 3.3 0 0 1 1.65 2.85z"
        fill="currentColor"
      />
    </svg>
  );
}

/** 原版 LibTV Desktop `module-913779.js` 斜杠菜单展开更多图标。 */
export function SlashMoreDotsIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        fill="currentColor"
        fillOpacity={0.6}
        d="M2.813 7.688a1.313 1.313 0 1 1 0 2.625 1.313 1.313 0 0 1 0-2.626m6.187 0a1.312 1.312 0 1 1 0 2.624 1.312 1.312 0 0 1 0-2.624m6.188 0a1.312 1.312 0 1 1 0 2.624 1.312 1.312 0 0 1 0-2.624"
      />
    </svg>
  );
}

/** 原版 LibTV Desktop `module-913779.js` 斜杠菜单技能图标。 */
export function SlashSkillRowIcon({ size = 18, ...props }: IconProps) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false" {...props}>
      <path
        fill="currentColor"
        fillOpacity={0.6}
        d="M14.438 2.25c1.127 0 2.062.935 2.062 2.063v1.125c0 1.139-.924 2.062-2.062 2.062H13.5v6.189a2.06 2.06 0 0 1-2.061 2.061H4.337a2.09 2.09 0 0 1-2.087-2.087v-.35c0-1.14.924-2.063 2.063-2.063H4.5V4.31a2.06 2.06 0 0 1 2.063-2.06zM4.313 12.375a.94.94 0 0 0-.938.938v.35a.96.96 0 0 0 .962.962h5.265a2.05 2.05 0 0 1-.227-.936v-.377a.94.94 0 0 0-.937-.937zm2.25-9a.94.94 0 0 0-.663.273h-.001a.93.93 0 0 0-.274.662v6.94h2.813c1.138 0 2.062.923 2.062 2.063v.376c0 .517.42.936.936.936h.003c.517 0 .936-.42.936-.936V4.313c0-.33.08-.65.227-.938zM9.188 7.5a.563.563 0 0 1 0 1.125H8.062a.563.563 0 0 1 0-1.125zm.75-2.25a.562.562 0 1 1 0 1.125H8.062a.563.563 0 0 1 0-1.125zm4.5-1.875a.937.937 0 0 0-.938.938v2.062h.938c.517 0 .937-.42.937-.937V4.313a.953.953 0 0 0-.937-.938"
      />
    </svg>
  );
}

const PLUGIN_ARTWORK = {
  PluginDavinci: "/desktop-home/plugins/davinci.svg",
  PluginBaidu: "/desktop-home/plugins/baidu.svg",
  PluginGithub: "/desktop-home/plugins/github.svg",
  PluginOpencli: "/desktop-home/plugins/opencli.svg",
} as const;
const COMPUTER_TILE = "/desktop-home/plugins/computer-tile.png";
const COMPUTER_CURSOR = "/desktop-home/plugins/computer-cursor.svg";

export function preloadDesktopPluginIcons() {
  for (const src of [...Object.values(PLUGIN_ARTWORK), COMPUTER_TILE, COMPUTER_CURSOR]) {
    preload(src, { as: "image" });
  }
}

/** 对齐原版桌面插件品牌标。 */
export function DesktopPluginIcon({
  brandIcon,
  size = 18,
  monogram = "PL",
  tileColor = "#262626",
  tileTextColor = "#FFFFFF",
  className,
}: {
  readonly brandIcon?: DesktopPluginBrandIcon | undefined;
  readonly size?: number | undefined;
  readonly monogram?: string | undefined;
  readonly tileColor?: string | undefined;
  readonly tileTextColor?: string | undefined;
  readonly className?: string | undefined;
}) {
  const uid = useId();
  const radius = Math.max(4, Math.round(size * 0.22));

  switch (brandIcon) {
    case "PluginComputerUse": {
      const scale = size / 44;
      return (
        <span className={className} aria-hidden="true" style={{
          position: "relative",
          display: "inline-block",
          flexShrink: 0,
          overflow: "hidden",
          width: size,
          height: size,
          borderRadius: 10 * scale,
          boxShadow: `0 0 0 ${scale}px #ffffff1f`,
        }}>
          <img src={COMPUTER_TILE} width={size} height={size} alt="" draggable={false} />
          <img src={COMPUTER_CURSOR} alt="" draggable={false} style={{
            position: "absolute",
            left: 2.1172 * scale,
            top: 5.116 * scale,
            width: 38.56 * scale,
            height: 38.56 * scale,
          }} />
        </span>
      );
    }
    case "PluginDavinci":
    case "PluginBaidu":
    case "PluginGithub":
    case "PluginOpencli":
      return <img src={PLUGIN_ARTWORK[brandIcon]} width={size} height={size} className={className} alt="" draggable={false} />;
    case "PluginBlender":
      return (
        <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 18 18" fill="none" className={className} aria-hidden="true" focusable="false">
          <defs>
            <clipPath id={`${uid}-bl`}><path d="M2.455 3.681h13.09v10.638H2.455z" /></clipPath>
          </defs>
          <g clipPath={`url(#${uid}-bl)`}>
            <path fill="#fff" d="M7.394 9.64c.047-.824.452-1.552 1.067-2.067a3.56 3.56 0 0 1 2.295-.816c.882 0 1.69.31 2.291.816.615.515 1.019 1.243 1.067 2.068.046.846-.296 1.636-.896 2.22a3.53 3.53 0 0 1-2.462.969c-.979 0-1.852-.373-2.462-.969-.602-.584-.944-1.37-.896-2.216z" />
            <path fill="#265787" d="M9.233 9.54c.024-.424.232-.798.548-1.063a1.83 1.83 0 0 1 1.18-.419c.453 0 .868.159 1.177.42a1.5 1.5 0 0 1 .549 1.062c.023.435-.153.84-.46 1.141a1.81 1.81 0 0 1-1.266.498c-.503 0-.952-.192-1.266-.498a1.47 1.47 0 0 1-.46-1.139z" />
            <path fill="#EA7600" d="M6.526 10.437c.003.166.056.488.136.74.168.533.454 1.026.848 1.459.406.446.907.805 1.485 1.06a4.8 4.8 0 0 0 1.949.404c.683-.001 1.342-.14 1.949-.41a4.4 4.4 0 0 0 1.484-1.065c.397-.437.681-.93.848-1.464a3.7 3.7 0 0 0 .133-1.628 3.75 3.75 0 0 0-.541-1.47 4.1 4.1 0 0 0-.988-1.081l-3.992-3.05-.01-.008c-.262-.2-.704-.2-.99.001-.292.203-.326.538-.066.75H8.77l1.667 1.348-5.076.005h-.006c-.42 0-.824.273-.903.621-.082.352.203.646.64.646v.001l2.572-.005-4.602 3.498-.018.013c-.433.33-.573.878-.3 1.224.278.352.867.354 1.304.002l2.504-2.04s-.036.275-.034.439zm6.452.921c-.517.522-1.241.82-2.022.82-.782.002-1.506-.29-2.023-.813a2.4 2.4 0 0 1-.553-.859 2.241 2.241 0 0 1 .15-1.863 2.5 2.5 0 0 1 .615-.726 2.88 2.88 0 0 1 1.809-.628c.67 0 1.308.217 1.811.623.255.207.463.453.614.724.154.276.25.581.277.904.028.327-.015.652-.127.96a2.4 2.4 0 0 1-.553.86z" />
          </g>
        </svg>
      );
    case "PluginAfterEffects":
      return (
        <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 18 18" fill="none" className={className} aria-hidden="true" focusable="false">
          <rect width="18" height="18" fill="#00005B" rx="4" />
          <path fill="#99F" d="M7.579 11.291h-2.79l-.567 1.812a.144.144 0 0 1-.145.111H2.664q-.12 0-.084-.136l2.415-7.104c.024-.074.048-.147.072-.242q.048-.248.049-.502c-.007-.05.036-.094.084-.086h1.92q.084 0 .097.062l2.74 7.884q.037.124-.072.124h-1.57a.113.113 0 0 1-.12-.087zM5.224 9.764h1.908c-.313-1.072-.667-2.129-.954-3.208-.325 1.12-.625 2.158-.954 3.208M11.996 10.592c.111.92.884 1.358 1.74 1.34.481-.01.997-.085 1.448-.268q.06-.049.06.063v1.176a.16.16 0 0 1-.072.149c-.56.254-1.204.33-1.811.321-1.812 0-3.056-1.276-3.055-3.133-.005-1.76 1.137-3.245 2.91-3.245 1.503-.039 2.544 1.165 2.548 2.663q0 .41-.049.817a.11.11 0 0 1-.108.1c-1.2 0-2.407.017-3.61.017m0-1.129c.67 0 1.342.024 2.01-.006.101-.01.176-.03.176-.134-.014-.555-.483-1.012-1.027-.99-.656-.041-1.077.513-1.159 1.13" />
        </svg>
      );
    case "PluginComfyui":
      return (
        <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 18 18" fill="none" className={className} aria-hidden="true" focusable="false">
          <rect width="18" height="18" fill="#172DD7" rx="4.444" />
          <path fill="#F0FF41" d="M6.126 14.844c-.27 0-.49-.1-.632-.291-.147-.196-.185-.47-.105-.75l.32-1.128a.3.3 0 0 0-.047-.26.3.3 0 0 0-.236-.12h-.924c-.27 0-.49-.1-.632-.29-.147-.196-.185-.47-.105-.75l1.103-3.856.122-.424c.163-.574.76-1.042 1.33-1.042h1.105a.3.3 0 0 0 .284-.215l.366-1.283c.163-.574.76-1.041 1.33-1.041l2.363-.004h1.73c.27 0 .49.1.632.29.147.197.185.47.105.75l-.494 1.737c-.164.574-.76 1.041-1.331 1.041l-2.368.005H8.938a.3.3 0 0 0-.284.215l-.92 3.216a.3.3 0 0 0 .283.38l1.565-.003h1.724c.272 0 .49.1.633.291.147.196.185.47.105.75l-.495 1.736c-.163.575-.76 1.042-1.33 1.042l-2.368.004z" />
        </svg>
      );
    case "PluginFeishu":
      return (
        <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 18 18" fill="none" className={className} aria-hidden="true" focusable="false">
          <defs>
            <clipPath id={`${uid}-fs-a`}><rect width="18" height="18" rx="4" /></clipPath>
            <clipPath id={`${uid}-fs-b`}><path fill="#fff" d="M0 0h14.727v14.727H0z" /></clipPath>
          </defs>
          <g clipPath={`url(#${uid}-fs-a)`}>
            <rect width="18" height="18" fill="#FFF" rx="4" />
            <g transform="translate(1.636 1.636) scale(1.00002)">
              <g clipPath={`url(#${uid}-fs-b)`}>
                <path fill="#00D6B9" d="M7.93 7.856q.018-.016.035-.033.036-.031.068-.067l.047-.047.141-.14.819-.808.205-.204q.06-.057.12-.112a6 6 0 0 1 .453-.366q.16-.112.327-.213a4.4 4.4 0 0 1 .672-.327 3 3 0 0 1 .288-.1 8.1 8.1 0 0 0-1.533-3.077.74.74 0 0 0-.577-.275H3.073c-.106 0-.15.138-.065.2A17.3 17.3 0 0 1 7.917 7.87q.007-.005.014-.014" />
                <path fill="#3370FF" d="M5.582 13.07a8.14 8.14 0 0 0 7.254-4.447q-.106.203-.232.383l-.093.126a3.3 3.3 0 0 1-.45.474q-.063.055-.13.107-.08.061-.162.114a3 3 0 0 1-.45.252q-.105.046-.212.085a3.263 3.263 0 0 1-1.156.192 3.6 3.6 0 0 1-.768-.097l-.11-.027q-.154-.041-.304-.086l-.151-.044-.225-.068-.184-.058-.174-.058-.118-.04q-.071-.025-.143-.051L7.67 9.79l-.201-.073-.116-.045-.155-.06-.165-.066-.106-.042-.132-.055-.1-.042-.105-.047-.091-.04-.083-.037-.085-.039-.198-.09q-.057-.028-.114-.055l-.122-.06-.105-.05A17 17 0 0 1 .948 5.376a.11.11 0 0 0-.192.076l.004 5.65c0 .247.122.479.327.614a8.1 8.1 0 0 0 4.495 1.354" />
                <path fill="#133C9A" d="M14.563 5.704a4.6 4.6 0 0 0-2.056-.477 4.6 4.6 0 0 0-1.402.215l-.096.031a5.085 5.085 0 0 0-.525.215 4.4 4.4 0 0 0-.666.395q-.114.08-.223.169-.119.095-.23.197l-.12.112-.205.202-.821.81-.141.14-.047.047-.068.067-.034.033-.053.049q-.029.026-.058.054a8.2 8.2 0 0 1-1.686 1.194q.056.027.11.05l.087.041q.042.02.086.039l.083.037.09.04.105.047.101.043.132.054q.053.023.106.042.081.034.165.066l.155.06q.057.023.116.045.1.038.201.073l.103.037.143.05.118.041.174.058q.09.03.184.058.113.035.225.068l.15.044q.152.045.305.086.055.015.11.027.105.025.21.042.118.02.237.035.163.019.322.02a3.5 3.5 0 0 0 .557-.04 3.2 3.2 0 0 0 .81-.24q.12-.054.234-.117.055-.032.112-.066a3 3 0 0 0 .265-.182q.068-.052.132-.107a3 3 0 0 0 .222-.21q.053-.055.103-.113.063-.073.124-.15l.093-.127q.125-.18.23-.381l.08-.159.716-1.427-.002.004c.23-.505.55-.958.937-1.341" />
              </g>
            </g>
          </g>
        </svg>
      );
    case "PluginBrowser":
      return (
        <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 18 18" fill="none" className={className} aria-hidden="true" focusable="false">
          <rect width="18" height="18" fill="#1F6FEB" rx="4" />
          <rect width="12.5" height="10.5" x="2.75" y="3.75" fill="#FFF" rx="2" />
          <path fill="#BAE0FF" d="M2.75 5.75a2 2 0 0 1 2-2h8.5a2 2 0 0 1 2 2v1H2.75z" />
          <circle cx="4.5" cy="5.25" r="0.625" fill="#1F6FEB" />
          <circle cx="6.25" cy="5.25" r="0.625" fill="#1F6FEB" fillOpacity={0.55} />
          <path fill="#1F6FEB" d="M9.18 8.31a.436.436 0 0 0-.57.57l1.76 4.21c.16.39.72.36.84-.04l.52-1.72 1.72-.52c.4-.12.43-.68.04-.84z" />
        </svg>
      );
    case "PluginChrome":
      return (
        <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 18 18" fill="none" className={className} aria-hidden="true" focusable="false">
          <rect width="18" height="18" fill="#FFF" rx="4" />
          <path fill="#EA4335" d="M9 5.5h6.061a7 7 0 0 0-12.123 0l3.031 5.25h.003A3.496 3.496 0 0 1 9 5.5" />
          <path fill="#FBBC04" d="M12.03 10.75 9 16a6.998 6.998 0 0 0 6.06-10.499H9l-.001.003a3.496 3.496 0 0 1 3.032 5.247" />
          <path fill="#34A853" d="M5.97 10.75 2.938 5.503A6.998 6.998 0 0 0 9 16l3.03-5.25-.002-.001a3.496 3.496 0 0 1-6.06.002" />
          <path fill="#FFF" d="M9 12.499a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7" />
          <path fill="#1A73E8" d="M9 11.77a2.77 2.77 0 1 0 0-5.54 2.77 2.77 0 0 0 0 5.54" />
        </svg>
      );
    case "PluginNotion":
      return (
        <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 18 18" fill="none" className={className} aria-hidden="true" focusable="false">
          <rect x="1.5" y="1.5" width="15" height="15" rx="3.2" fill="#fff" stroke="#000" strokeWidth="1.1" />
          <path fill="#000" d="M6 5.2h1.45l3.6 5.5V5.2H12v7.6h-1.4L7 7.3v5.5H6z" />
        </svg>
      );
    case "PluginFfmpeg":
      return (
        <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 46 46" fill="none" className={className} aria-hidden="true" focusable="false">
          <rect width="45" height="45" x="0.5" y="0.5" fill="#181818" stroke="#fff" strokeOpacity={0.14} rx="10.5" />
          <path stroke="#fff" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.4" d="M23 29.23v3.791m0-20.041v3.791M29.23 23h3.792m-20.041 0h9.479M15.914 15.914 22.999 23l-7.085 7.086M27.406 27.404l2.681 2.681M27.406 18.595l2.681-2.68" />
        </svg>
      );
    case "PluginAppTools":
      return (
        <svg xmlns="http://www.w3.org/2000/svg" width={size} height={size} viewBox="0 0 46 46" fill="none" className={className} aria-hidden="true" focusable="false">
          <rect width="45" height="45" x="0.5" y="0.5" fill="#181818" stroke="#fff" strokeOpacity={0.14} rx="10.5" />
          <path stroke="#fff" strokeLinejoin="round" strokeWidth="2" d="M25.784 27.454a7.237 7.237 0 0 0 6.836-9.62l-2.94 2.94a3.15 3.15 0 1 1-4.453-4.455l2.939-2.939a7.237 7.237 0 0 0-9.064 9.621l-5.324 5.402a2.7 2.7 0 0 0 3.819 3.82l5.401-5.325a7.2 7.2 0 0 0 2.785.556Z" />
        </svg>
      );
    default:
      return (
        <span
          aria-hidden="true"
          className={className}
          style={{
            display: "inline-flex",
            width: size,
            height: size,
            flexShrink: 0,
            alignItems: "center",
            justifyContent: "center",
            borderRadius: radius,
            backgroundColor: tileColor,
            color: tileTextColor,
            fontSize: Math.max(8, Math.round(size * 0.34)),
            fontWeight: 600,
            lineHeight: 1,
          }}
        >
          {monogram}
        </span>
      );
  }
}
