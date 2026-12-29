// Feeds the HTML prototype: one JSON message per line.
import { watch } from "./system";

const send = (message: unknown) => process.stdout.write(JSON.stringify(message) + "\n");
watch({ reading: send, icons: (icons) => send({ icons }), error: (e) => console.error(e) });
setInterval(() => process.ppid === 1 && process.exit(), 2000);
