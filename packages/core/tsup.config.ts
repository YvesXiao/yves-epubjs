import { defineConfig } from "tsup"

export default defineConfig({
  target: "chrome83",
  // These packages ship modern syntax. Lower it with the core output.
  noExternal: [/^@formatjs\//]
})
