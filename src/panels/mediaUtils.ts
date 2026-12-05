export type MediaKind = 'image' | 'model3d';

export type FileKind = 'markdown' | 'code' | 'data' | 'image' | 'model3d' | 'other';

export const IMAGE_EXTENSIONS = new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'svg',
  'bmp',
  'ico',
  'avif',
]);

export const MODEL_3D_EXTENSIONS = new Set(['glb', 'gltf', 'obj', 'stl', 'fbx']);

export const CODE_EXTENSIONS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'gd',
  'gdshader',
  'glsl',
  'wgsl',
  'hlsl',
  'shader',
  'toml',
  'css',
  'html',
  'yaml',
  'yml',
  'rs',
  'cs',
  'lua',
  'py',
  'c',
  'h',
  'cpp',
  'hpp',
  'cc',
  'cxx',
  'sh',
  'bash',
  'zsh',
  'mk',
  'cmake',
  'godot',
  'tres',
  'tscn',
]);

const EXTENSIONLESS_CODE_NAMES = new Set(['makefile', 'gnumakefile', 'dockerfile', 'justfile']);

export const DATA_EXTENSIONS = new Set(['json']);

export function getFileExtension(path: string): string {
  const clean = path.split(/[?#]/)[0] ?? '';
  const base = clean.split('/').pop() ?? '';
  const idx = base.lastIndexOf('.');
  if (idx < 0 || idx === base.length - 1) return '';
  return base.slice(idx + 1).toLowerCase();
}

export function getMediaKind(path: string): MediaKind | null {
  const ext = getFileExtension(path);
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (MODEL_3D_EXTENSIONS.has(ext)) return 'model3d';
  return null;
}

export function getFileKind(path: string): FileKind {
  const ext = getFileExtension(path);
  if (ext === 'md' || ext === 'mdx') return 'markdown';
  if (DATA_EXTENSIONS.has(ext)) return 'data';
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (MODEL_3D_EXTENSIONS.has(ext)) return 'model3d';
  if (CODE_EXTENSIONS.has(ext)) return 'code';
  const base = (path.split(/[?#]/)[0] ?? '').split('/').pop()?.toLowerCase() ?? '';
  if (EXTENSIONLESS_CODE_NAMES.has(base)) return 'code';
  return 'other';
}

export function resolvePanelForWorkspaceFile(
  relPath: string,
  options?: { openMarkdownInNeovim?: boolean; nvimAvailable?: boolean }
): 'media' | 'gamedata' | 'code' | 'markdown' {
  const kind = getFileKind(relPath);
  if (kind === 'image' || kind === 'model3d') return 'media';
  if (kind === 'data') return 'gamedata';
  if (kind === 'markdown') {
    return options?.openMarkdownInNeovim && options?.nvimAvailable ? 'code' : 'markdown';
  }
  // Both 'code' and plain text ('other' such as .txt, .cfg, .ini, .env, .log, .csv)
  // open in the unified Code / Neovim terminal editor in the center panel.
  return 'code';
}

export function getLanguageLabel(path: string): string {
  const ext = getFileExtension(path);
  const base = (path.split(/[?#]/)[0] ?? '').split('/').pop()?.toLowerCase() ?? '';
  if (!ext && EXTENSIONLESS_CODE_NAMES.has(base)) {
    return base === 'dockerfile' ? 'Dockerfile' : 'Makefile';
  }
  switch (ext) {
    case 'ts':
      return 'TypeScript';
    case 'tsx':
      return 'TSX';
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'JavaScript';
    case 'jsx':
      return 'JSX';
    case 'gd':
      return 'GDScript';
    case 'gdshader':
    case 'glsl':
    case 'wgsl':
    case 'hlsl':
    case 'shader':
      return 'Shader';
    case 'json':
      return 'JSON';
    case 'toml':
      return 'TOML';
    case 'yaml':
    case 'yml':
      return 'YAML';
    case 'md':
    case 'mdx':
      return 'Markdown';
    case 'css':
      return 'CSS';
    case 'html':
      return 'HTML';
    case 'rs':
      return 'Rust';
    case 'cs':
      return 'C#';
    case 'lua':
      return 'Lua';
    case 'py':
      return 'Python';
    case 'c':
    case 'h':
      return 'C';
    case 'cpp':
    case 'hpp':
    case 'cc':
    case 'cxx':
      return 'C++';
    case 'sh':
    case 'bash':
    case 'zsh':
      return 'Shell';
    case 'mk':
    case 'cmake':
      return 'Makefile';
    case 'godot':
      return 'Godot Project';
    case 'tscn':
    case 'tres':
      return 'Godot Scene';
    default:
      return ext ? ext.toUpperCase() : 'Text';
  }
}

export function getMimeTypeForExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    case 'svg':
      return 'image/svg+xml';
    case 'bmp':
      return 'image/bmp';
    case 'ico':
      return 'image/x-icon';
    case 'avif':
      return 'image/avif';
    case 'glb':
      return 'model/gltf-binary';
    case 'gltf':
      return 'model/gltf+json';
    default:
      return 'application/octet-stream';
  }
}

type Uint8ArrayConstructorWithFromBase64 = Uint8ArrayConstructor & {
  fromBase64?: (base64: string) => Uint8Array;
};

export function base64ToUint8Array(base64: string): Uint8Array {
  const fromBase64 = (Uint8Array as Uint8ArrayConstructorWithFromBase64).fromBase64;
  if (typeof fromBase64 === 'function') {
    return fromBase64.call(Uint8Array, base64);
  }
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
