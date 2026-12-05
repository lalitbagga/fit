// ESLint flat config (Next 16 removed `next lint`; lint via the ESLint CLI).
// eslint-config-next@16 exports a ready-made flat config array that bundles
// the TS parser plus react, react-hooks, import and jsx-a11y plugins.
import next from "eslint-config-next";

const config = [
  // Ignore build output, dependencies and stale agent worktrees
  { ignores: [".next/**", "node_modules/**", ".claude/**", ".vercel/**"] },
  ...next,
];

export default config;