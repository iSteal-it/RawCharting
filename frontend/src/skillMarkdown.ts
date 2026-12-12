import { parse } from 'yaml';

export function parseSkillMarkdown(source: string, filename: string) {
  let instructions = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  let name = '';
  let description = '';
  if (instructions.startsWith('---\n')) {
    const header = instructions.match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
    if (!header) throw new Error('Close the YAML header with a line containing three dashes.');
    const data = parse(header[1], { schema: 'core', maxAliasCount: 0 });
    if (typeof data?.name === 'string') name = data.name.trim();
    if (typeof data?.description === 'string') description = data.description.trim();
    instructions = instructions.slice(header[0].length).trim();
  }
  if (!instructions) throw new Error('The file has no Markdown instructions.');
  name ||= instructions.match(/^#\s+(.+)$/m)?.[1].trim() || filename.replace(/\.md$/i, '');
  return { name, description, instructions };
}
