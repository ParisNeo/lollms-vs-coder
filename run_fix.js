
const { execSync } = require('child_process');
try {
  const out = execSync('python rewrite_gpsp.py', { encoding: 'utf8' });
  console.log('REWRITE:', out.trim());
} catch (e) {
  console.log('REWRITE_ERR:', (e.stdout || '') + (e.stderr || ''));
}
try {
  execSync('npx esbuild ./src/extension.ts --bundle --outfile=out/extension.js --external:vscode --format=cjs --platform=node --target=es2020', { stdio: 'pipe' });
  console.log('EXTENSION_BUILD_OK');
} catch (e) {
  console.log('BUILD_FAIL');
  console.log((e.stdout || '') + (e.stderr || ''));
}
