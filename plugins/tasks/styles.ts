import css from "./generated.css";

// The document survives a plugin reload. Replace the previous bundle's rules
// without changing their position in the host's cascade.
if (typeof document !== "undefined") {
  const style =
    document.getElementById("tasks-styles") ?? document.createElement("style");
  style.id = "tasks-styles";
  if (style.textContent !== css) style.textContent = css;
  if (!style.isConnected) document.head.append(style);
}
