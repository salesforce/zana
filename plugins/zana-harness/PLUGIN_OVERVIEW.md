# Zana Harness

Zana Harness is an optional thread provider. It runs its own Pi Durable model loop in an isolated child of the Zana server. It can start a conversation with a registered Project even if no project machine is online.

Enable the plugin and open **Settings → Model accounts**. Add an OpenAI, Anthropic or Google API key with a label, or supply a key through the server environment. Saved keys use this device’s protected storage. Choose **Use account** to switch and **Default model** to select a model. Existing threads keep their accounts. To switch on the next turn, choose a model labeled with the intended account. Eligible local users can also sign in with ChatGPT.

A saved key takes precedence over the provider’s environment key. Removing it can restore the environment key. Model availability depends on your account. Credentials are checked on the first request and API usage can incur charges. CLI subscriptions are separate.

Under **How the agent uses tools**, choose Code Mode to combine authorized reads, Programs and direct tools for both paths, or Direct tools for individual calls. Actions always follow their own permission checks. Use `tools.zana({method: "help"})` in a program to explore Project and thread summaries. Long programs can continue in the background. Use `script_output` to retrieve saved results without repeating the original call.

A connected machine is required to list Project files. Turn on **Read project text (experimental)** to let the model read eligible UTF-8 source and documentation files up to 2 MiB in 32 KiB pages from that Project on an updated macOS or Linux host.

**Send uploaded images to the model** lets supported models receive up to four Project uploads, totaling 4 MiB. **Web search with OpenAI** lets an OpenAI model search a public query through its own API. Both start off. **Web search with Anthropic** is independent. To retry an OpenAI rate limit with Anthropic, enable both providers and **Retry rate-limited OpenAI searches with Anthropic**. That sends the same public query to both services and may incur charges from each.

Use a separate new thread to try Zana Harness. Existing provider histories and defaults stay in place.

The settings worker uses the standard plugin sandbox with network access for the configured catalog and sign-in flow, including the local callback. It requests no process execution or extra filesystem access. The server runs model turns separately. Project commands still require host authorization and user approval.
