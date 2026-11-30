const main = document.querySelector('#main');
const nav = document.querySelector('#navigation');
const theme = document.querySelector('#theme');
const root = document.documentElement;
const integer = new Intl.NumberFormat('tr-TR');
const money = new Intl.NumberFormat('tr-TR', { style: 'currency', currency: 'TRY' });
const dateLabel = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const sections = {
  overview: 'Genel Bakış', reports: 'Geçmiş Raporlar', campaigns: 'Kampanya Merkezi', updates: 'Proje Gelişmeleri',
  daily: 'Günlük Veri Girişi', channels: 'Satış Kanalları', people: 'Erişim Talepleri',
};
const management = new Set(['daily', 'channels', 'people']);
const states = { new: 'Yeni hesap', pending: 'Onay bekliyor', approved: 'Onaylı', denied: 'Erişim kapalı', owner: 'Yönetici' };
const deliveryStates = { queued: 'Sırada', sent: 'Gönderildi', failed: 'Başarısız', cancelled: 'İptal edildi' };
const keys = [['uploaded', 'Yüklenen ürün'], ['uploading', 'Yüklenmekte'], ['sales', 'Satış adedi'], ['revenue', 'Ciro'], ['target', 'Ürün hedefi']];
const kinds = ['İndirim', 'Kupon', 'Ücretsiz kargo', 'Diğer'];
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const date = (value, format = dateLabel) => format.format(new Date(value + 'T00:00:00Z'));
const metric = (key, value) => value == null ? '—' : key === 'revenue' ? money.format(value / 100) : integer.format(value);
const empty = message => '<p class="empty">' + escape(message) + '</p>';
const options = (items, value) => items.map(([id, label]) => '<option value="' + escape(id) + '"' + (String(id) === String(value) ? ' selected' : '') + '>' + escape(label) + '</option>').join('');
const pageHead = (title, detail = '') => '<div class="page-head"><div><h1>' + escape(title) + '</h1>' + (detail ? '<p>' + escape(detail) + '</p>' : '') + '</div></div>';
const action = (name, label, value = '', css = '') => '<button type="button" class="button ' + css + '" data-action="' + name + '" data-value="' + escape(value) + '">' + escape(label) + '</button>';
const input = (name, value, type = 'text', extra = '') => '<input name="' + name + '" type="' + type + '" value="' + escape(value) + '" ' + extra + '>';
const field = (label, control, wide = false) => '<label' + (wide ? ' class="wide"' : '') + '>' + label + control + '</label>';
const checked = value => value ? ' checked' : '';
let session;
let current;
let viewVersion = 0;
let chartObserver;
let drawChart;
let flash = '';
let visibleItems = [];
let archive = false;
let page = 0;
let dailyDay;
let reportFilters = {};
let editor = null;
let campaignRequestId;

function syncTheme(value) {
  root.dataset.theme = value;
  theme.textContent = value === 'dark' ? '☀ Açık tema' : '☾ Koyu tema';
  drawChart?.();
}

let storedTheme;
try { storedTheme = localStorage.getItem('voltesa-theme'); } catch { /* Browser storage may be disabled. */ }
syncTheme(['light', 'dark'].includes(storedTheme) ? storedTheme : matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
theme.addEventListener('click', () => {
  const value = root.dataset.theme === 'dark' ? 'light' : 'dark';
  syncTheme(value);
  try { localStorage.setItem('voltesa-theme', value); } catch { /* The current tab still uses this theme. */ }
});

async function api(path, data) {
  const response = await fetch('/api/' + path, data === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    throw new Error(result?.error || (response.redirected || response.status === 401
      ? 'Oturumunuz sona erdi. Yeniden giriş için sayfayı yenileyin.' : 'Sunucuya ulaşılamadı.'));
  }
  return result;
}

const owner = () => session?.role === 'owner';
const canRead = () => owner() || session?.role === 'approved';
const dateRange = (start, end) => date(start) + ' – ' + date(end);

function notice(text, kind = 'success') {
  return '<p class="notice ' + kind + '" role="' + (kind === 'error' ? 'alert' : 'status') + '">' + escape(text) + '</p>';
}

function navigation() {
  document.querySelector('#trail').textContent = canRead() ? sections[current] : 'Erişim';
  nav.innerHTML = canRead() ? Object.entries(sections).filter(([key]) => owner() || !management.has(key))
    .map(([key, label]) => (key === 'overview' ? '<span class="nav-label">TAKİP</span>' : key === 'daily' ? '<span class="nav-label">YÖNETİM</span>' : '')
      + '<a class="nav-item" href="#' + key + '"' + (current === key ? ' aria-current="page"' : '') + '>' + label + '</a>').join('') : '';
}

function targetList(channels) {
  if (!channels.length) return empty('Bu aralık için kanal bulunamadı.');
  return channels.map(channel => {
    const counts = channel.day ? metric('uploaded', channel.uploaded) + ' / ' + metric('target', channel.target) : 'Veri bekleniyor';
    return '<div class="target"><div class="row"><strong>' + escape(channel.name) + '</strong><span class="muted">' + counts + '</span></div>'
      + (channel.target > 0 ? '<progress max="' + channel.target + '" value="' + Math.min(channel.target, channel.uploaded)
        + '" aria-label="' + escape(channel.name) + ' ürün hedefi"></progress>' : '')
      + (channel.day ? '<span class="meta">Son kayıt · ' + date(channel.day, shortDate) + '</span>' : '') + '</div>';
  }).join('');
}

function cards(data, overview = false) {
  return '<div class="cards">' + keys.map(([key, label]) => {
    const daily = overview && (key === 'sales' || key === 'revenue');
    const hasToday = data.series.at(-1)?.sales !== null;
    const value = daily ? (hasToday ? data.series.at(-1)[key] : null) : (data.hasData ? data.totals[key] : null);
    return '<div class="card"><span class="label">' + (daily ? 'Bugünkü ' + label.toLocaleLowerCase('tr') : label) + '</span><strong class="metric">' + metric(key, value) + '</strong></div>';
  }).join('') + '</div>';
}

function panelHead(title, detail = '', link = '') {
  return '<div class="panel-head"><div><h2>' + title + '</h2>' + (detail ? '<p>' + detail + '</p>' : '') + '</div>' + link + '</div>';
}

function listEntries(items, editable = false) {
  return items.map(item => '<article class="entry"><div class="row"><h3>' + escape(item.title) + '</h3><time class="meta" datetime="' + item.day + '">'
    + date(item.day) + '</time></div><p>' + escape(item.body) + '</p>' + (editable ? '<div class="actions spaced">'
      + action('edit', 'Düzenle', item.id) + action('delete-update', 'Sil', item.id, 'danger') + '</div>' : '') + '</article>').join('');
}

function chart(series) {
  const canvas = main.querySelector('canvas');
  if (!canvas || !series.some(point => point.sales !== null)) return;
  const ctx = canvas.getContext('2d');
  drawChart = () => {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (width < 50 || height < 50) return;
    const scale = Math.min(devicePixelRatio || 1, 2);
    canvas.width = width * scale;
    canvas.height = height * scale;
    ctx.scale(scale, scale);
    const styles = getComputedStyle(root);
    const color = name => styles.getPropertyValue('--' + name).trim();
    const max = Math.max(4, ...series.map(point => point.sales || 0));
    const step = Math.ceil(max / 4);
    const left = max >= 100000 ? 64 : max >= 1000 ? 48 : 29;
    const bottom = height - 27;
    const plotWidth = width - left - 10;
    const plotHeight = bottom - 15;
    const slot = plotWidth / series.length;
    ctx.font = '11px system-ui';
    ctx.textAlign = 'right';
    ctx.fillStyle = color('muted');
    ctx.strokeStyle = color('line');
    for (let tick = 0; tick <= 4; tick++) {
      const y = bottom - tick * plotHeight / 4;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(width - 4, y);
      ctx.stroke();
      ctx.fillText(integer.format(tick * step), left - 5, y + 3, left - 5);
    }
    ctx.textAlign = 'center';
    const labelEvery = Math.max(1, Math.ceil(45 / slot));
    for (const [index, point] of series.entries()) {
      const x = left + (index + 0.5) * slot;
      if (point.sales !== null) {
        const barHeight = point.sales / (step * 4) * plotHeight;
        const barWidth = Math.max(1, Math.min(30, slot * .58));
        ctx.fillStyle = color('accent');
        ctx.fillRect(x - barWidth / 2, bottom - Math.max(2, barHeight), barWidth, Math.max(2, barHeight));
      }
      if (index % labelEvery === 0) {
        ctx.fillStyle = color('muted');
        ctx.fillText(date(point.day, shortDate), x, height - 6, Math.max(12, slot * labelEvery));
      }
    }
  };
  chartObserver = new ResizeObserver(drawChart);
  chartObserver.observe(canvas);
  drawChart();
}

function chartMarkup(series) {
  if (!series.some(point => point.sales !== null)) return empty('Bu aralıkta günlük satış kaydı yok.');
  const label = series.length <= 14 ? series.map(point => date(point.day, shortDate) + ' ' + (point.sales ?? 'kayıt yok')).join(', ') : 'Seçili tarihlerde günlük satış adetleri. Ayrıntılar günlük kayıt tablosunda.';
  return '<canvas role="img" aria-label="' + escape(label) + '">' + escape(label) + '</canvas>';
}

async function showOverview() {
  const [data, updates, campaigns] = await Promise.all([api('report'), api('updates'), api('campaigns')]);
  const running = campaigns.items.filter(item => item.status !== 'Tamamlandı').slice(0, 3);
  const html = '<div class="hero"><div><h1>Genel Bakış</h1><p>' + date(session.today) + ' · E-ticaret operasyonları</p></div>'
    + (owner() ? '<a class="button" href="#daily">Günlük veri gir</a>' : '') + '</div>' + cards(data, true)
    + '<div class="dual"><section class="panel">' + panelHead('Günlük satışlar', 'Son 7 gün · ' + dateRange(data.start, data.end), '<a href="#reports">Raporları aç</a>')
    + chartMarkup(data.series) + '</section><section class="panel">' + panelHead('Kanal hedefleri') + targetList(data.channels) + '</section></div>'
    + '<div class="dual"><section class="panel">' + panelHead('Proje gelişmeleri', '', '<a href="#updates">Tüm gelişmeler</a>')
    + (listEntries(updates.items.slice(0, 3)) || empty('Henüz proje gelişmesi eklenmedi.')) + '</section><section class="panel">'
    + panelHead('Kampanyalar', '', '<a href="#campaigns">Kampanya merkezini aç</a>') + (running.map(item =>
      '<article class="entry"><h3>' + escape(item.title) + '</h3><span class="meta">' + escape(item.channel) + ' · ' + item.status
      + ' · ' + date(item.ends, shortDate) + '</span></article>').join('') || empty('Aktif veya planlanan kampanya yok.')) + '</section></div>';
  return { html, series: data.series };
}

function table(headers, rows) {
  return '<div class="table-wrap"><table><thead><tr>' + headers.map(label => '<th scope="col">' + label + '</th>').join('')
    + '</tr></thead><tbody>' + rows + '</tbody></table></div>';
}

function cells(values) {
  return values.map((value, index) => index ? '<td>' + value + '</td>' : '<th scope="row">' + value + '</th>').join('');
}

async function showReports() {
  const [data, channels] = await Promise.all([api('report?' + new URLSearchParams(reportFilters)), api('channels')]);
  const filters = '<form id="report-form" class="fields filters">'
    + field('Başlangıç', input('start', data.start, 'date', 'required')) + field('Bitiş', input('end', data.end, 'date', 'required'))
    + field('Satış kanalı', '<select name="channel">' + options([[0, 'Tüm kanallar'], ...channels.map(item => [item.id, item.name])], reportFilters.channel ?? 0) + '</select>')
    + '<button class="button primary">Raporu getir</button></form>';
  const channelRows = data.channels.map(row => '<tr>' + cells([escape(row.name) + (row.active ? '' : ' <span class="meta">(Pasif)</span>'),
    row.day ? date(row.day) : '—', ...keys.map(([key]) => metric(key, row.day == null ? null : row[key]))]) + '</tr>').join('');
  const dayRows = data.series.map(point => '<tr>' + cells([date(point.day), metric('sales', point.sales), metric('revenue', point.revenue)]) + '</tr>').join('');
  const html = pageHead(sections.reports, 'Tarih aralığına ve satış kanalına göre sonuçları inceleyin.')
    + '<section class="panel">' + filters + '</section>' + cards(data)
    + '<section class="panel">' + panelHead('Günlük satışlar') + chartMarkup(data.series) + '</section>'
    + '<section class="panel">' + panelHead('Kanal dökümü', 'Ürün ve hedef sayıları, bitiş tarihine kadar girilen son kanal kaydından alınır.')
    + (channelRows ? table(['Kanal', 'Son kayıt', ...keys.map(([, label]) => label)], channelRows) : empty('Seçili kanalda kayıt yok.')) + '</section>'
    + '<section class="panel">' + panelHead('Günlük kayıtlar') + table(['Tarih', 'Satış adedi', 'Ciro'], dayRows) + '</section>';
  return { html, series: data.series };
}

function paging(result) {
  if (!page && !result.hasMore) return '';
  return '<div class="actions spaced">' + (page ? action('prev', 'Önceki sayfa') : '')
    + '<span class="meta">Sayfa ' + (page + 1) + '</span>' + (result.hasMore ? action('next', 'Sonraki sayfa') : '') + '</div>';
}

async function showCampaigns() {
  const [result, channels, delivery] = await Promise.all([api('campaigns?archive=' + Number(archive) + '&page=' + page),
    owner() ? api('channels') : [], owner() && session.telegram ? api('admin/telegram') : []]);
  const editorMarkup = owner() ? campaignForm(channels) : '';
  const cards = result.items.map(item => '<article class="panel campaign"><div class="row"><span class="meta">' + escape(item.channel) + ' · ' + item.kind
    + '</span><span class="pill ' + (item.status === 'Aktif' ? 'live' : item.status === 'Planlanan' ? '' : 'neutral') + '">' + item.status
    + '</span></div><h3>' + escape(item.title) + '</h3><span class="meta">' + dateRange(item.starts, item.ends) + '</span><p>' + escape(item.description) + '</p>'
    + (owner() ? '<div class="actions">' + action('edit', 'Düzenle', item.id) + (archive ? action('restore', 'Arşivden çıkar', item.id)
      : action('archive', 'Arşivle', item.id)) + action('delete', 'Sil', item.id, 'danger') + '</div>' : '') + '</article>').join('');
  const html = pageHead(sections.campaigns, 'Satış kanallarındaki kampanyalar ve arşiv.')
    + editorMarkup + (delivery.length ? '<p class="meta">Telegram duyuruları · ' + delivery.map(item => deliveryStates[item.state] + ' ' + item.count).join(' · ') + '</p>' : '')
    + '<div class="actions actions-tabs"><button class="button" type="button" data-action="archive-tab" data-value="0" aria-pressed="' + !archive
    + '">Kampanyalar</button><button class="button" type="button" data-action="archive-tab" data-value="1" aria-pressed="' + archive
    + '">Arşiv</button></div>' + (cards ? '<div class="campaign-grid">' + cards + '</div>' : '<section class="panel">' + empty(archive ? 'Arşivde kampanya yok.' : 'Henüz kampanya yayınlanmadı.') + '</section>')
    + paging(result);
  return { html, items: result.items, channels };
}

function campaignForm(channels) {
  const item = editor || {};
  const allowed = channels.filter(channel => channel.active || (editor && channel.id === editor.channel_id));
  if (!allowed.length) return '<section class="panel">' + empty('Kampanya oluşturmak için aktif bir satış kanalı ekleyin.') + '</section>';
  return '<section class="panel"><h2>' + (editor ? 'Kampanyayı düzenle' : 'Yeni kampanya') + '</h2><form id="campaign-form"><div class="fields">'
    + field('Kampanya adı', input('title', item.title, 'text', 'required maxlength="120"'))
    + field('Satış kanalı', '<select name="channel_id">' + options(allowed.map(channel => [channel.id, channel.name]), item.channel_id) + '</select>')
    + field('Kampanya türü', '<select name="kind">' + options(kinds.map(kind => [kind, kind]), item.kind) + '</select>')
    + field('Başlangıç tarihi', input('starts', item.starts || session.today, 'date', 'required'))
    + field('Bitiş tarihi', input('ends', item.ends || session.today, 'date', 'required'))
    + field('Açıklama', '<textarea name="description" required maxlength="1500">' + escape(item.description) + '</textarea>', true)
    + (!editor && session.telegram ? '<label class="check wide"><input type="checkbox" name="notify"> Onaylı Telegram kullanıcılarına duyur</label>' : '')
    + '</div><div class="actions"><button class="button primary">' + (editor ? 'Değişiklikleri kaydet' : 'Kampanyayı yayınla') + '</button>'
    + (editor ? action('cancel', 'Vazgeç') : '') + '</div></form></section>';
}

async function showUpdates() {
  const result = await api('updates?page=' + page);
  const item = editor || {};
  const form = owner() ? '<section class="panel"><h2>' + (editor ? 'Gelişmeyi düzenle' : 'Yeni gelişme') + '</h2><form id="update-form"><div class="fields">'
    + field('Başlık', input('title', item.title, 'text', 'required maxlength="120"'))
    + field('Tarih', input('day', item.day || session.today, 'date', 'required max="' + session.today + '"'))
    + field('Gelişme', '<textarea name="body" required maxlength="2000">' + escape(item.body) + '</textarea>', true)
    + '</div><div class="actions"><button class="button primary">Gelişmeyi kaydet</button>' + (editor ? action('cancel', 'Vazgeç') : '') + '</div></form></section>' : '';
  return { html: pageHead(sections.updates) + form + '<section class="panel">' + (listEntries(result.items, owner()) || empty('Henüz proje gelişmesi eklenmedi.'))
    + paging(result) + '</section>', items: result.items };
}

async function showDaily() {
  const channels = await api('admin/daily?day=' + dailyDay);
  const rows = channels.map(channel => {
    const inputs = keys.map(([key, label]) => {
      const amount = channel[key] ?? '';
      const value = key === 'revenue' && amount !== '' ? (amount / 100).toFixed(2).replace('.', ',') : amount;
      return input(key, value, 'text', 'inputmode="' + (key === 'revenue' ? 'decimal' : 'numeric')
        + '" maxlength="15" aria-label="' + escape(channel.name + ' ' + label) + '"');
    });
    return '<tr data-channel="' + channel.channel_id + '">' + cells([escape(channel.name)
      + (channel.active ? '' : ' <span class="meta">(Pasif)</span>'), ...inputs]) + '</tr>';
  }).join('');
  const html = pageHead(sections.daily, 'Aynı günün kanal verilerini tek seferde girin veya düzeltin.')
    + '<section class="panel"><form id="daily-date" class="actions">' + field('Kayıt tarihi', input('day', dailyDay, 'date', 'required max="' + session.today + '"'))
    + '<button class="button">Günü aç</button></form></section><section class="panel"><h2>' + date(dailyDay) + '</h2>'
    + (channels.length ? '<form id="daily-form"><p class="muted">Bir satırdaki beş alanı doldurun. Ciroyu TL olarak girin. Boş veya değişmeyen satırlar kaydedilmez.</p>'
      + table(['Kanal', ...keys.map(([key, label]) => key === 'revenue' ? 'Ciro (TL)' : label)], rows)
      + '<div class="actions spaced"><button class="button primary">Değişiklikleri kaydet</button></div></form>'
      : empty('Veri girebilmek için bir satış kanalını etkinleştirin.')) + '</section>';
  return { html };
}

async function showChannels() {
  const channels = await api('channels');
  const rows = channels.map(item => '<tr>' + cells([escape(item.name), item.active ? '<span class="pill live">Aktif</span>' : '<span class="pill neutral">Pasif</span>',
    action('edit', 'Düzenle', item.id)]) + '</tr>').join('');
  return { html: pageHead(sections.channels, 'Yeni satış kanalları ekleyin veya mevcut kanalları yönetin.')
    + '<section class="panel"><h2>' + (editor ? 'Kanalı düzenle' : 'Yeni satış kanalı') + '</h2><form id="channel-form"><div class="fields">'
    + field('Kanal adı', input('name', editor?.name, 'text', 'required maxlength="80"'))
    + '<label class="check"><input type="checkbox" name="active"' + checked(editor?.active ?? true) + '> Kanal aktif</label></div>'
    + '<div class="actions"><button class="button primary">Kanalı kaydet</button>' + (editor ? action('cancel', 'Vazgeç') : '')
    + '</div></form></section><section class="panel">' + table(['Satış kanalı', 'Durum', 'İşlem'], rows) + '</section>', items: channels };
}

async function showPeople() {
  const result = await api('admin/people?page=' + page);
  const rows = result.items.map((person, index) => '<tr>' + cells([escape(person.label)
      + (person.medium === 'telegram' ? '<br><span class="meta">' + escape(person.identity) + '</span>' : ''),
    person.medium === 'web' ? 'Web' : 'Telegram', states[person.status],
    '<div class="actions">' + (person.status === 'approved' ? '' : action('approve', 'Onayla', index, 'primary'))
    + (person.status === 'denied' ? '' : action('deny', person.status === 'pending' ? 'Reddet' : 'Erişimi kaldır', index, 'danger')) + '</div>']) + '</tr>').join('');
  return { html: pageHead(sections.people, 'Web ve Telegram hesapları ayrı onaylanır. Onaylı hesaplar panel verilerini okuyabilir.')
    + '<section class="panel">' + (rows ? table(['Hesap', 'Kaynak', 'Durum', 'İşlem'], rows) : empty('Henüz erişim talebi yok.'))
    + paging(result) + '</section>', items: result.items };
}

function accessView() {
  const role = session.role;
  const descriptions = {
    new: 'Şirket verilerini görüntülemek için uygulama sahibinden erişim isteyin.',
    pending: 'Talebiniz uygulama sahibinin onayını bekliyor.',
    denied: 'Bu hesabın erişimi kapalı. Gerekirse uygulama sahibiyle iletişime geçin.',
  };
  return pageHead('Panel erişimi') + '<section class="panel"><h2>' + states[role] + '</h2><p>'
    + descriptions[role] + '</p>' + (role === 'new' ? action('request', 'Erişim iste', '', 'primary') : role === 'pending' ? action('refresh', 'Durumu yenile') : '') + '</section>';
}

const renderers = { overview: showOverview, reports: showReports, campaigns: showCampaigns,
  updates: showUpdates, daily: showDaily, channels: showChannels, people: showPeople };

async function render() {
  const version = ++viewVersion;
  navigation();
  chartObserver?.disconnect();
  drawChart = null;
  main.setAttribute('aria-busy', 'true');
  main.innerHTML = '<p class="loading" role="status">Yükleniyor…</p>';
  try {
    const result = canRead() ? await renderers[current]() : { html: accessView() };
    if (version !== viewVersion) return;
    visibleItems = result.items ?? [];
    main.innerHTML = (flash ? notice(flash) : '') + result.html;
    flash = '';
    if (result.series) chart(result.series);
  } catch (error) {
    if (version === viewVersion) main.innerHTML = notice(error.message, 'error') + action('refresh', 'Yeniden dene');
  } finally {
    if (version === viewVersion) main.setAttribute('aria-busy', 'false');
  }
}

function route() {
  const requested = location.hash.slice(1);
  if (requested === 'main') return;
  const destination = Object.hasOwn(sections, requested) && (owner() || !management.has(requested)) ? requested : 'overview';
  if (current !== destination) {
    current = destination;
    archive = false;
    page = 0;
    editor = null;
    void render();
    main.focus();
  }
}

async function refreshSession() {
  session = await api('session');
  dailyDay ||= session.today;
  document.querySelector('#identity').textContent = session.email + ' · ' + states[session.role];
  document.querySelector('#logout').hidden = false;
}

function errorAt(control, error) {
  const element = document.createElement('div');
  element.innerHTML = notice(error.message, 'error');
  main.querySelector('.notice')?.remove();
  if (main.contains(control)) main.prepend(element.firstElementChild);
}

async function perform(control, work) {
  if (control.disabled) return;
  control.disabled = true;
  try {
    await work();
  } catch (error) {
    errorAt(control, error);
  } finally {
    control.disabled = false;
  }
}

main.addEventListener('click', event => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const { action: name, value } = button.dataset;
  void perform(button, async () => {
    const id = Number(value);
    if (name === 'refresh' || name === 'request') {
      if (name === 'request') await api('access', {});
      await refreshSession();
    } else if (name === 'archive-tab') {
      archive = value === '1';
      page = 0;
      editor = null;
    } else if (name === 'prev' || name === 'next') {
      page += name === 'next' ? 1 : -1;
      editor = null;
    } else if (name === 'edit' || name === 'cancel') {
      editor = name === 'edit' ? visibleItems.find(item => item.id === id) : null;
    } else if (['archive', 'delete', 'restore'].includes(name)) {
      if (name === 'delete' && !confirm('Kampanya panelden silinsin mi?')) return;
      await api('admin/campaign/visibility', { id, action: name });
      flash = { archive: 'Kampanya arşivlendi.', restore: 'Kampanya arşivden çıkarıldı.', delete: 'Kampanya silindi.' }[name];
      if (visibleItems.length === 1 && page) page--;
      editor = null;
    } else if (name === 'delete-update') {
      if (!confirm('Proje gelişmesi silinsin mi?')) return;
      await api('admin/update/delete', { id });
      flash = 'Gelişme silindi.';
      if (visibleItems.length === 1 && page) page--;
      editor = null;
    } else if (name === 'approve' || name === 'deny') {
      const person = visibleItems[id];
      await api('admin/people', { medium: person.medium, identity: person.identity, status: name === 'approve' ? 'approved' : 'denied' });
      flash = 'Erişim durumu güncellendi.';
    }
    await render();
    if (name === 'edit') main.querySelector('form input')?.focus();
  });
});

function readDaily(form) {
  const result = [];
  for (const row of form.querySelectorAll('[data-channel]')) {
    const inputs = [...row.querySelectorAll('input')];
    if (!inputs.some(input => input.value !== input.defaultValue)) continue;
    const data = { channel_id: Number(row.dataset.channel) };
    for (const input of inputs) {
      const value = input.value.trim();
      const cash = input.name === 'revenue';
      if (!(cash ? /^\d+([,.]\d{1,2})?$/ : /^\d+$/).test(value)) {
        input.focus();
        throw new Error('Satırdaki bütün alanları geçerli sayılarla doldurun. Ciro en fazla iki ondalık basamak içerebilir.');
      }
      const [lira, fraction = ''] = value.split(/[,.]/);
      data[input.name] = cash ? Number(lira) * 100 + Number(fraction.padEnd(2, '0')) : Number(value);
    }
    result.push(data);
  }
  if (!result.length) throw new Error('Kaydedilecek bir değişiklik bulunamadı.');
  return result;
}

main.addEventListener('submit', event => {
  event.preventDefault();
  const form = event.target;
  const values = Object.fromEntries(new FormData(form));
  const button = event.submitter || form.querySelector('button');
  void perform(button, async () => {
    if (form.id === 'report-form') {
      const span = (Date.parse(values.end) - Date.parse(values.start)) / 86_400_000;
      if (span < 0 || span > 365) throw new Error('Bitiş tarihini ve en fazla 366 günlük rapor aralığını kontrol edin.');
      reportFilters = values;
    }
    if (form.id === 'daily-date') {
      if ([...main.querySelectorAll('#daily-form input')].some(input => input.value !== input.defaultValue)
        && !confirm('Kaydedilmemiş değişiklikler var. Başka güne geçilsin mi?')) return;
      dailyDay = values.day;
    }
    if (form.id === 'daily-form') {
      const result = await api('admin/daily', { day: dailyDay, rows: readDaily(form) });
      flash = result.saved + ' kanal kaydı kaydedildi.';
    }
    if (form.id === 'campaign-form') {
      if (!editor) campaignRequestId ||= crypto.randomUUID();
      const result = await api('admin/campaign', { ...values, id: editor?.id, request_id: campaignRequestId,
        channel_id: Number(values.channel_id), notify: values.notify === 'on' });
      flash = editor ? 'Kampanya güncellendi.' : values.notify === 'on'
        ? 'Kampanya yayınlandı. Telegram duyuru kuyruğuna ' + result.queued + ' alıcı eklendi.' : 'Kampanya yayınlandı.';
      if (!editor) { campaignRequestId = undefined; page = 0; archive = false; }
    }
    if (form.id === 'update-form') {
      await api('admin/update', { ...values, id: editor?.id });
      flash = 'Gelişme kaydedildi.';
      page = 0;
    }
    if (form.id === 'channel-form') {
      await api('admin/channel', { ...values, id: editor?.id, active: values.active === 'on' });
      flash = 'Kanal kaydedildi.';
    }
    editor = null;
    await render();
  });
});

try {
  await refreshSession();
  route();
  if (!current) { current = 'overview'; await render(); }
  addEventListener('hashchange', route);
} catch (error) {
  main.setAttribute('aria-busy', 'false');
  main.innerHTML = pageHead('Panel erişimi') + notice(error.message, 'error');
}
