/**
 * The environment a child process is started with, as a mutable string map.
 * `NodeJS.ProcessEnv` is assignable to this, and so is a plain object literal.
 */
export type ChildEnv = Record<string, string | undefined>;

/**
 * A UTF-8 locale for a child process whose environment names none.
 *
 * POSIX resolves a category through `LC_ALL`, then `LC_<CATEGORY>`, then `LANG`.
 * Any one of them being set means a locale was chosen, UTF-8 or not, and it is
 * left alone.
 *
 * `C.UTF-8` rather than `en_US.UTF-8`: it names no language, and it is the one
 * UTF-8 locale a Linux host is most likely to have without generating locales.
 * `en_US.UTF-8` is often not installed there, and glibc then falls back to the
 * C locale, which would make this default do nothing.
 *
 * Windows is left alone: a POSIX locale is not verified there, and a WSL or Git
 * Bash session brings its own.
 *
 * Both env builders call this, the PTY in `host-daemon` and the ACP bridge for
 * its agent children, so the two paths cannot drift.
 */
export const DEFAULT_UTF8_LOCALE = "C.UTF-8";

function hasUserLocale(env: ChildEnv): boolean {
  return [env.LC_ALL, env.LC_CTYPE, env.LANG].some(
    (value) => (value ?? "").trim() !== "",
  );
}

/** Mutates and returns `env`, adding `LANG` when it named no locale. */
export function withDefaultUtf8Locale(
  env: ChildEnv,
  platform: NodeJS.Platform = process.platform,
): ChildEnv {
  if (platform !== "win32" && !hasUserLocale(env)) {
    env.LANG = DEFAULT_UTF8_LOCALE;
  }
  return env;
}
