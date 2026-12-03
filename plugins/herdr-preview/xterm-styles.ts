import sheet from '@xterm/xterm/css/xterm.css';

// FitAddon measures xterm's parent. The inner mount fills the shadow host at every panel size.
export default sheet + `
.terminal-mount, .terminal-mount > .xterm { width: 100%; height: 100%; }
.xterm .xterm-viewport { background-color: var(--terminal-background, var(--herdr-canvas)); }
`;
