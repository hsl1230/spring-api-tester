const esbuild = require('esbuild');

const production = process.argv.includes('--production');
const watch = process.argv.includes('--watch');

async function main() {
  const extensionCtx = await esbuild.context({
    entryPoints: ['src/extension.ts'],
    bundle: true,
    format: 'cjs',
    minify: production,
    minifyWhitespace: production,
    minifyIdentifiers: production,
    minifySyntax: production,
    sourcemap: !production,
    sourcesContent: false,
    platform: 'node',
    target: ['node18'],
    legalComments: 'none',
    drop: production ? ['debugger'] : [],
    treeShaking: true,
    outfile: 'out/extension.js',
    external: ['vscode'],
    logLevel: 'info',
  });

  if (watch) {
    await extensionCtx.watch();
    console.log('[Spring API Tester] Watching for changes...');
  } else {
    await extensionCtx.rebuild();
    await extensionCtx.dispose();
    console.log('[Spring API Tester] Build complete');
  }
}

main().catch(e => {
  console.error('[Spring API Tester] Build failed:', e);
  process.exit(1);
});
