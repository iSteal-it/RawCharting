import { api, type Mt5Status } from './api';
import { showAppToast } from './buttonFeedback';
import { deriveMt5AccountKey, type JournalStore } from './journalStore';

export function initJournalTerminal(store: JournalStore, beforeBind?: () => Promise<void>) {
  const select = document.getElementById('journal-terminal') as HTMLSelectElement;
  let current = '';
  let generation = 0;

  async function refresh(): Promise<void> {
    if (store.getSettings().mt5_binding) return;
    const request = ++generation;
    select.disabled = true;
    try {
      const { terminals } = await api.getTerminals();
      if (request !== generation) return;
      const options = terminals.filter(t => t.running).map(t => {
        const label = [t.broker_name || t.terminal_name, t.account_login, t.server].filter(Boolean).join(' · ');
        return new Option(label + ' — ' + t.path, t.path);
      });
      select.replaceChildren(new Option('Choose terminal...', ''), ...options,
        new Option(options.length ? 'Refresh terminals' : 'No running terminals · Retry', 'refresh'));
    } catch {
      if (request === generation) select.replaceChildren(new Option('Unavailable', ''), new Option('Retry', 'refresh'));
    } finally {
      if (request === generation) select.disabled = false;
    }
  }

  function sync(): boolean {
    const binding = store.getSettings().mt5_binding;
    const key = JSON.stringify([store.getActiveJournalId(), binding?.path, binding?.account_key]);
    if (key === current) return false;
    current = key;
    ++generation;
    if (binding) {
      select.replaceChildren(new Option('Locked · ' + binding.account_key + ' — ' + binding.path, binding.path));
      select.disabled = true;
      select.title = binding.path + ' · Create a new journal to use a different terminal or account.';
    } else {
      select.title = 'Choose the permanent MT5 terminal for this journal';
      select.replaceChildren(new Option('Choose terminal...', ''));
      void refresh();
    }
    return true;
  }

  async function poll(): Promise<Mt5Status | null> {
    const binding = store.getSettings().mt5_binding;
    if (!binding) return null;
    const status = await api.getJournalStatus(binding.path);
    if (status.connected && deriveMt5AccountKey(status) !== binding.account_key) {
      select.title = 'Sync paused. Sign in to ' + binding.account_key + ' on ' + binding.path;
      return null;
    }
    if (!status.connected) {
      return null;
    }
    select.title = binding.path + ' · Create a new journal to use a different terminal or account.';
    return status;
  }

  select.addEventListener('change', async () => {
    const path = select.value;
    if (!path || store.getSettings().mt5_binding) return;
    if (path === 'refresh') return refresh();
    if (document.querySelector('#journal-book-inline:not(.hidden), #jp-journal-inline:not(.hidden)')) {
      select.value = '';
      showAppToast('Finish or cancel the journal change before choosing a terminal.', 'warn', 4000);
      return;
    }
    const request = ++generation;
    const jid = store.getActiveJournalId();
    select.disabled = true;
    try {
      const status = await api.getJournalStatus(path);
      if (request !== generation) return;
      const key = deriveMt5AccountKey(status);
      if (!key || !status.account_login || !status.server) throw new Error(status.message);
      const name = store.getActiveJournal()?.name ?? jid;
      if (!window.confirm(`Permanently link "${name}" to ${status.broker_name} · ${key}?\n\n${path}\n\nA different terminal or account will require a new journal.`)) return;
      await beforeBind?.();
      if (request === generation) await store.bindTerminal(jid, path, key);
    } catch (error) {
      const missingRoute = error instanceof Error && 'status' in error && error.status === 404;
      const message = missingRoute
        ? 'Journal terminal support is missing. Restart RawCharting from Launch_Chart.bat, then refresh this page.'
        : error instanceof Error ? error.message : 'Could not link MT5';
      showAppToast(message, 'warn', 6000);
      await store.loadSettingsFromServer(jid);
    } finally {
      if (request === generation) {
        select.value = '';
        select.disabled = false;
      }
    }
  });
  return { sync, refresh, poll };
}
