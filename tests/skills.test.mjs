import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSkillMarkdown } from '../frontend/src/skillMarkdown.ts';

test('reads SKILL.md front matter and preserves Markdown', () => {
  const source = ['---', 'name: nightly-review', 'description: >', '  Review', '  each evening.',
    '---', '# Summary', '', '- Keep **levels**'].join('\r\n');
  assert.deepEqual(parseSkillMarkdown(source, 'SKILL.md'), {
    name: 'nightly-review', description: 'Review each evening.', instructions: '# Summary\n\n- Keep **levels**',
  });
});

test('supports Markdown without metadata and rejects empty instructions', () => {
  assert.equal(parseSkillMarkdown('# Overview\nBody', 'SKILL.md').name, 'Overview');
  assert.equal(parseSkillMarkdown('Body', 'levels.md').name, 'levels');
  assert.throws(() => parseSkillMarkdown('---\nname: empty\n---', 'SKILL.md'));
  assert.throws(() => parseSkillMarkdown('---\nname: incomplete', 'SKILL.md'));
});
