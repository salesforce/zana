/** Zana's app bundler imports xterm's stylesheet as text for the shadow root. */
declare module '@xterm/xterm/css/xterm.css' {
  const stylesheet: string;
  export default stylesheet;
}
