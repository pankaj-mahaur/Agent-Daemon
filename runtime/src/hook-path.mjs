// The hook script ad writes into host hook configs: runtime/bin/hook.mjs, ad's entry
// to agent-daemon-memory's dispatcher (it sets AGENT_DAEMON_HOME first). The package's
// own HOOK_PATH points inside node_modules, which knows nothing of ad's tree.
import { fileURLToPath } from "node:url";

export const HOOK_PATH = fileURLToPath(new URL("../bin/hook.mjs", import.meta.url));
