import { describe, expect, test } from 'bun:test';
import { join, relative } from 'node:path';
import ts from 'typescript';

const root = join(import.meta.dir, '..');
const config = ts.readConfigFile(join(root, 'tsconfig.app.json'), ts.sys.readFile);
if (config.error) throw new Error(String(config.error.messageText));
const {
  options,
  fileNames,
  errors: configErrors,
} = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
const cache = ts.createModuleResolutionCache(
  root,
  ts.sys.useCaseSensitiveFileNames ? String : (s) => s.toLowerCase(),
  options,
);
const sourcePath = (file: string) => relative(root, file).replaceAll('\\', '/');

function moduleSpecifier(node: ts.Node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
    return node.arguments[0];
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
    return node.argument.literal;
  if (ts.isExternalModuleReference(node)) return node.expression;
}

function checkFile(path: string, code: string, exceptions = new Map<string, string>()) {
  const file = ts.createSourceFile(join(root, path), code, ts.ScriptTarget.Latest);
  const [, layer, slice] = path.split('/');
  const errors: string[] = [];

  function location(node: ts.Node) {
    const { line, character } = file.getLineAndCharacterOfPosition(node.getStart(file));
    return `${path}:${line + 1}:${character + 1}`;
  }

  function visit(node: ts.Node) {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ts.isIdentifier(node.tagName) &&
      node.tagName.text === 'select'
    ) {
      const key = location(node);
      if (exceptions.get(key)?.trim()) exceptions.delete(key);
      else errors.push(`${key} Используйте Select из @/shared вместо <select>.`);
    }

    const spec = moduleSpecifier(node);
    if (spec && ts.isStringLiteralLike(spec)) {
      const target = ts.resolveModuleName(
        spec.text,
        file.fileName,
        options,
        ts.sys,
        cache,
      ).resolvedModule;
      if (target) {
        const [dir, to, page] = sourcePath(target.resolvedFileName).split('/');
        if (
          dir === 'src' &&
          to === 'app' &&
          ['pages', 'widgets', 'features', 'entities', 'shared'].includes(layer)
        )
          errors.push(
            `${location(spec)} ${spec.text} — передайте зависимость из app или вынесите общий код в нижний слой.`,
          );
        if (dir === 'src' && layer === 'pages' && to === 'pages' && slice !== page)
          errors.push(
            `${location(spec)} ${spec.text} — вынесите общий код страниц в нижний слой или свяжите страницы в app.`,
          );
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return errors;
}

function unusedExceptions(exceptions: Map<string, string>) {
  return Array.from(
    exceptions.keys(),
    (key) => `${key} Удалите устаревшее исключение <select> или уточните место и причину.`,
  );
}

test('frontend sources follow UI and import conventions', () => {
  const exceptions = new Map<string, string>();
  expect(configErrors).toEqual([]);
  const errors = fileNames.flatMap((file) =>
    checkFile(sourcePath(file), ts.sys.readFile(file)!, exceptions),
  );
  expect([...errors, ...unusedExceptions(exceptions)]).toEqual([]);
});

describe('native select', () => {
  const path = 'src/features/example/View.tsx';
  const code = '<>\n<select></select>\n<select />\n</>';

  test('reports each opening once and ignores components, comments and text', () => {
    expect(checkFile(path, code)).toEqual([
      `${path}:2:1 Используйте Select из @/shared вместо <select>.`,
      `${path}:3:1 Используйте Select из @/shared вместо <select>.`,
    ]);
    expect(checkFile(path, '<><Select />{/* <select /> */}{"<select>"}</>')).toEqual([]);
  });

  test('requires a reason and matches just one element at the specified location', () => {
    const exceptions = new Map([[`${path}:2:1`, 'Нужен системный выбор ОС']]);
    expect(checkFile(path, code, exceptions)).toEqual([expect.stringContaining(':3:1 ')]);
    expect(unusedExceptions(exceptions)).toEqual([]);
    exceptions.set(`${path}:2:1`, ' ');
    expect(checkFile(path, code, exceptions)).toHaveLength(2);
    exceptions.set(`${path}:2:1`, 'Системный выбор');
    checkFile(path, '<Select />', exceptions);
    expect(unusedExceptions(exceptions)).toEqual([expect.stringContaining(`${path}:2:1`)]);
  });
});

describe('module boundaries', () => {
  test('lower layers cannot depend on app, but the entry point and app can', () => {
    const code = "export * from '@/app/router/routeTitles';";
    for (const layer of ['pages', 'widgets', 'features', 'entities', 'shared']) {
      const path = `src/${layer}/example/index.ts`;
      expect(checkFile(path, code)).toEqual([expect.stringContaining(`${path}:1:15`)]);
      expect(checkFile(path, "import '@/shared/routing/routes'")).toEqual([]);
    }
    expect(checkFile('src/main.tsx', code)).toEqual([]);
    expect(checkFile('src/app/index.ts', code)).toEqual([]);
  });

  test('pages may load their own modules and app may compose different pages', () => {
    const path = 'src/pages/home/index.ts';
    const code = "import('../media'); import type { MediaPage } from '@/pages/media';";
    expect(checkFile(path, code)).toEqual([
      expect.stringContaining(`${path}:1:8 ../media`),
      expect.stringContaining('@/pages/media'),
    ]);
    expect(checkFile('src/pages/media/index.ts', "import('./ui/MediaView')")).toEqual([]);
    expect(
      checkFile('src/app/index.ts', "import('@/pages/home'); import('@/pages/media')"),
    ).toEqual([]);
  });
});
