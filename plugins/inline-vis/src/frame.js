// Adapted from get-bb/bb 12ebafd436, plugins/inline-vis. See LICENSE.bb.
export const FRAME_MIN_HEIGHT = 80;
export const FRAME_MAX_HEIGHT = 2e3;
export const FRAME_HEIGHT_BEFORE_FIRST_REPORT = 224;
const APP_VARIABLES = [
  ["--background", "--background"],
  ["--foreground", "--foreground"],
  ["--muted", "--muted"],
  ["--muted-foreground", "--muted-foreground"],
  ["--subtle-foreground", "--subtle-foreground"],
  ["--card", "--card"],
  ["--card-foreground", "--foreground"],
  ["--popover", "--popover"],
  ["--popover-foreground", "--popover-foreground"],
  ["--primary", "--primary"],
  ["--primary-foreground", "--primary-foreground"],
  ["--secondary", "--secondary"],
  ["--secondary-foreground", "--secondary-foreground"],
  ["--accent", "--accent"],
  ["--accent-foreground", "--accent-foreground"],
  ["--border", "--border"],
  ["--input", "--input"],
  ["--ring", "--ring"],
  ["--surface-raised", "--surface-raised-solid"],
  ["--surface-recessed", "--surface-recessed-solid"],
  ["--brand", "--timeline-accent"],
  ["--destructive", "--destructive"],
  ["--destructive-foreground", "--destructive-foreground"],
  ["--destructive-text", "--destructive-text"],
  ["--warning", "--warning"],
  ["--warning-text", "--warning-text"],
  ["--success", "--success"],
  ["--attention", "--attention"],
  ["--diff-added", "--diff-added"],
  ["--diff-removed", "--diff-removed"],
  ["--shadow-xs", "--shadow-xs"],
  ["--shadow-sm", "--shadow-sm"],
  ["--shadow-md", "--shadow-md"],
  ["--shadow-lg", "--shadow-lg"],
  ["--radius", "--radius"],
  ["--font-sans", "--font-sans"],
  ["--font-mono", "--font-mono"],
  ["--chart-1", "--timeline-accent"]
];
export const FRAME_THEME_TOKENS = APP_VARIABLES;
const CHART_SERIES_AFTER_THE_ACCENT = {
  light: ["#0d9488", "#d97706", "#9333ea", "#e11d48", "#65a30d"],
  dark: ["#2dd4bf", "#fbbf24", "#c084fc", "#fb7185", "#a3e635"]
};
export function frameTheme(appearance, readToken) {
  const variables = {};
  for (const [name, token] of FRAME_THEME_TOKENS) {
    const value = readToken(token).trim();
    if (value.length > 0) variables[name] = value;
  }
  CHART_SERIES_AFTER_THE_ACCENT[appearance].forEach((color, index) => {
    variables[`--chart-${index + 2}`] = color;
  });
  return { appearance, variables };
}
export function frameThemesEqual(left, right) {
  const names = Object.keys(left.variables);
  return left.appearance === right.appearance && names.length === Object.keys(right.variables).length && names.every((name) => left.variables[name] === right.variables[name]);
}
const HOST_CONTEXT_CHANGED_METHOD = "ui/notifications/host-context-changed";
const OPEN_LINK_METHOD = "ui/open-link";
const SIZE_CHANGED_METHOD = "ui/notifications/size-changed";
export function frameThemeMessage(theme) {
  return {
    jsonrpc: "2.0",
    method: HOST_CONTEXT_CHANGED_METHOD,
    params: { theme: theme.appearance, styles: { variables: theme.variables } }
  };
}
function isRecord(value) {
  return typeof value === "object" && value !== null;
}
function field(value, name) {
  return isRecord(value) ? value[name] : void 0;
}
export function readFrameContentHeight(data) {
  if (field(data, "jsonrpc") !== "2.0") return void 0;
  if (field(data, "method") !== SIZE_CHANGED_METHOD) return void 0;
  const height = field(field(data, "params"), "height");
  return typeof height === "number" && Number.isFinite(height) && height > 0 ? height : void 0;
}
export function readFrameLinkRequest(data) {
  if (field(data, "jsonrpc") !== "2.0") return void 0;
  if (field(data, "method") !== OPEN_LINK_METHOD) return void 0;
  const id = field(data, "id");
  const url = field(field(data, "params"), "url");
  if (typeof id !== "string" && typeof id !== "number") return void 0;
  return typeof url === "string" && /^https?:\/\//i.test(url) ? { id, url } : void 0;
}
export function frameResult(id) {
  return { jsonrpc: "2.0", id, result: {} };
}
export function clampFrameHeight(height) {
  return Math.min(
    FRAME_MAX_HEIGHT,
    Math.max(FRAME_MIN_HEIGHT, Math.round(height))
  );
}
export function frameHeight(input) {
  const { requested, contentHeight, remembered } = input;
  const fitted = contentHeight ?? remembered;
  if (fitted === void 0) {
    return clampFrameHeight(requested ?? FRAME_HEIGHT_BEFORE_FIRST_REPORT);
  }
  return clampFrameHeight(Math.min(fitted, requested ?? FRAME_MAX_HEIGHT));
}
const SCROLLS_WITHOUT_A_SCROLLBAR = "html{scrollbar-width:none}html::-webkit-scrollbar{display:none}";
const FOCUS_OUTLINE_INSIDE_THE_ELEMENT = ":where(:focus-visible){outline:2px solid var(--ring)}:focus-visible{outline-width:2px!important;outline-offset:-2px!important}";
const BASE_CSS = "html{background:var(--background);color:var(--foreground);font-family:var(--font-sans);font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%}body{margin:0}code,kbd,pre,samp{font-family:var(--font-mono)}" + SCROLLS_WITHOUT_A_SCROLLBAR + FOCUS_OUTLINE_INSIDE_THE_ELEMENT;
const withoutCssTerminators = (value) => value.replace(/[;{}<>]/g, "");
function rootRule(theme) {
  const declarations = Object.entries(theme.variables).filter(([name]) => /^--[a-z0-9-]+$/.test(name)).map(([name, value]) => `${name}:${withoutCssTerminators(value)};`).join("");
  const appearance = theme.appearance === "light" ? "light" : "dark";
  return `:root{color-scheme:${appearance};${declarations}}`;
}
// This is a fixed program. No document, URL, theme or protocol value is
// interpolated into JavaScript. Theme changes only replace the theme stylesheet.
const BOOTSTRAP_SCRIPT = `(function() {
  const style = document.getElementById("bb-theme");
  if (!style || window.parent === window) return;
  window.addEventListener("message", event => {
    if (event.source !== window.parent) return;
    const data = event.data;
    if (data?.jsonrpc !== "2.0" || data.method !== "ui/notifications/host-context-changed") return;
    const variables = data.params?.styles?.variables;
    if (!variables || typeof variables !== "object") return;
    const appearance = data.params.theme === "light" ? "light" : "dark";
    let css = ":root{color-scheme:" + appearance + ";";
    for (const [key, value] of Object.entries(variables)) {
      if (/^--[a-z0-9-]+$/.test(key) && typeof value === "string") {
        css += key + ":" + value.replace(/[;{}<>]/g, "") + ";";
      }
    }
    style.textContent = css + "}";
  });
  let sequence = 0;
  document.addEventListener("click", event => {
    if (!event.isTrusted) return;
    const link = event.composedPath().find(node => node?.matches?.("a[href]"));
    if (!link) return;
    const href = link.getAttribute("href");
    event.preventDefault();
    if (href.startsWith("#")) {
      location.hash = href;
      return;
    }
    let url;
    try { url = new URL(href, document.baseURI); } catch { return; }
    if (!/^https?:$/.test(url.protocol)) return;
    window.parent.postMessage({ jsonrpc: "2.0", id: "bb-link-" + (++sequence),
      method: "ui/open-link", params: { url: url.href } }, "*");
  }, true);
  let lastHeight;
  function reportSize() {
    const root = document.documentElement;
    const height = Math.ceil(root.scrollHeight > root.clientHeight ? root.scrollHeight : root.getBoundingClientRect().height);
    if (height === lastHeight) return;
    lastHeight = height;
    window.parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height } }, "*");
  }
  const observer = window.ResizeObserver && new window.ResizeObserver(reportSize);
  observer?.observe(document.documentElement);
  document.addEventListener("DOMContentLoaded", () => {
    if (document.body) observer?.observe(document.body);
    reportSize();
  });
  window.addEventListener("load", reportSize);
})();`;
const attribute = (value) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
function headMarkup(scan, options) {
  // HTML parses style bodies as raw text. A CSS escape cannot start an HTML tag.
  const fonts = (options.fontCss ?? "").replace(/</g, "\\3c ");
  return [
    /<meta\s[^>]*charset/i.test(scan.slice(0, 4096)) ? "" : '<meta charset="utf-8">',
    /<meta\s[^>]*name\s*=\s*["']?viewport/i.test(scan) ? "" : '<meta name="viewport" content="width=device-width, initial-scale=1">',
    /<base\s/i.test(scan) ? "" : `<base href="${attribute(options.baseHref)}">`,
    fonts.length > 0 ? `<style>${fonts}</style>` : "",
    `<style id="bb-theme">${rootRule(options.theme)}</style><style id="bb-base">${BASE_CSS}</style>`,
    `<script>${BOOTSTRAP_SCRIPT}<\/script>`
  ].join("");
}
function blankNonMarkup(html) {
  const scan = html.replace(
    /<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title|xmp|iframe|noembed|noframes|noscript)\b[\s\S]*?(?:<\/\1\s*>|$)|<plaintext\b[\s\S]*$/gi,
    (match) => " ".repeat(match.length)
  );
  const parts = [];
  let depth = 0;
  let start = 0;
  let at = 0;
  for (const match of scan.matchAll(/<(\/?)template(?:\s[^>]*)?\/?>/gi)) {
    if (!match[1]) {
      if (depth++ === 0) start = match.index;
    } else if (depth > 0 && --depth === 0) {
      const end = match.index + match[0].length;
      parts.push(scan.slice(at, start), " ".repeat(end - start));
      at = end;
    }
  }
  if (depth > 0) {
    parts.push(scan.slice(at, start), " ".repeat(scan.length - start));
    at = scan.length;
  }
  parts.push(scan.slice(at));
  return parts.join("");
}
export function frameDocument(html, options) {
  const scan = blankNonMarkup(html);
  const markup = headMarkup(scan, options);
  const headOpen = /<head(?:\s[^>]*)?>/i.exec(scan);
  if (headOpen) {
    const at = headOpen.index + headOpen[0].length;
    return html.slice(0, at) + markup + html.slice(at);
  }
  const htmlOpen = /<html(?:\s[^>]*)?>/i.exec(scan);
  if (htmlOpen) {
    const at = htmlOpen.index + htmlOpen[0].length;
    return `${html.slice(0, at)}<head>${markup}</head>${html.slice(at)}`;
  }
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  if (doctype) {
    const at = doctype[0].length;
    return `${html.slice(0, at)}<head>${markup}</head>${html.slice(at)}`;
  }
  return `<!doctype html><head>${markup}</head>${html}`;
}
