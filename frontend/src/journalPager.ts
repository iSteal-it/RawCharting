// Keep paging in the display layer. The caller owns the complete, sorted result.
export const TRADE_PAGE_SIZE = 40;

export function pageRange(count: number, requested: number, size = TRADE_PAGE_SIZE) {
  const pages = Math.max(1, Math.ceil(count / size));
  const page = Math.min(pages - 1, Math.max(0, Math.trunc(requested) || 0));
  return { page, pages, start: page * size, end: Math.min((page + 1) * size, count) };
}

export function createPager(label: string, change: (page: number) => void) {
  const node = document.createElement('div');
  node.className = 'journal-pager';
  node.setAttribute('role', 'group');
  node.setAttribute('aria-label', label + ' pages');
  node.hidden = true;
  let current = 0;
  const step = (text: string, delta: number) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.className = 'tb-btn';
    button.onclick = () => change(current + delta);
    return button;
  };
  const prev = step('‹ Previous', -1), next = step('Next ›', 1);
  const input = document.createElement('input');
  input.type = 'number';
  input.min = '1';
  input.setAttribute('aria-label', label + ' page');
  const total = document.createElement('span');
  const commit = () => {
    const value = input.valueAsNumber;
    input.value = String(current + 1);
    if (Number.isInteger(value) && value !== current + 1) change(value - 1);
  };
  input.onchange = commit;
  input.onkeydown = event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      commit();
    }
  };
  node.append(prev, input, total, next);
  function update(page: number, pages: number) {
    current = page;
    node.hidden = pages <= 1;
    input.value = String(page + 1);
    input.max = String(pages);
    total.textContent = '/ ' + pages;
    prev.disabled = page === 0;
    next.disabled = page === pages - 1;
  }
  return { node, update };
}

// Append after any fixed summary. Replace only this list's rows on page changes.
export function appendPagedRows(parent: HTMLElement, label: string, count: number,
    render: (index: number) => HTMLElement, focus = 0) {
  const rows = document.createElement('div');
  rows.style.display = 'contents';
  const pager = createPager(label, page => {
    draw(page);
    parent.scrollTop = 0;
  });
  function draw(requested: number) {
    const { page, pages, start, end } = pageRange(count, requested);
    const batch = document.createDocumentFragment();
    for (let i = start; i < end; i++) batch.append(render(i));
    rows.replaceChildren(batch);
    pager.update(page, pages);
  }
  draw(Math.floor(focus / TRADE_PAGE_SIZE));
  if (!pager.node.hidden) parent.append(pager.node);
  parent.append(rows);
}
