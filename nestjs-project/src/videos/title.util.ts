export function titleFromFileName(fileName: string): string {
  const withoutExtension = fileName.replace(/\.[^./\\]+$/, '').trim();
  if (withoutExtension.length === 0) {
    return 'video';
  }
  return withoutExtension.slice(0, 255);
}
