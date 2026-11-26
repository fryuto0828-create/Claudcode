/** 承認依頼やディレクターの報告をスマホ等に通知する（任意）。Slack / Discord / ntfy / 汎用JSON に対応 */
export class Notifier {
  constructor({ url = process.env.NOTIFY_WEBHOOK_URL, format = process.env.NOTIFY_FORMAT || 'generic', dashboardUrl = process.env.DASHBOARD_URL } = {}) {
    this.url = url;
    this.format = format;
    this.dashboardUrl = dashboardUrl;
  }

  async notify(title, body = '') {
    if (!this.url) return;
    const text = `${title}\n${body}${this.dashboardUrl ? `\n${this.dashboardUrl}` : ''}`.slice(0, 1900);
    let init;
    switch (this.format) {
      case 'slack': init = { body: JSON.stringify({ text }), headers: { 'content-type': 'application/json' } }; break;
      case 'discord': init = { body: JSON.stringify({ content: text }), headers: { 'content-type': 'application/json' } }; break;
      case 'ntfy': init = { body: body.slice(0, 1800), headers: { Title: encodeURIComponent(title), Tags: 'robot' } }; break;
      default: init = { body: JSON.stringify({ title, body, text }), headers: { 'content-type': 'application/json' } };
    }
    try {
      await fetch(this.url, { method: 'POST', ...init, signal: AbortSignal.timeout(10_000) });
    } catch (e) {
      console.warn('[notify] 送信失敗:', e.message);
    }
  }
}
