(() => {
  const view = document.getElementById('view');
  const navigation = document.getElementById('navigation');
  const modal = document.getElementById('modal');
  const modalTitle = document.getElementById('modal-title');
  const modalContent = document.getElementById('modal-content');
  const modalActions = document.getElementById('modal-actions');
  const loginScreen = document.getElementById('login-screen');
  const appShell = document.getElementById('app-shell');
  const roles = {
    HR: {
      label: 'Admin HR',
      pages: [
        ['dashboard', '⌂', 'Dashboard'],
        ['departemen', '▤', 'Departemen'],
        ['jabatan', '▧', 'Jabatan'],
        ['karyawan', '♙', 'Karyawan'],
        ['komponen', '＋', 'Komponen gaji'],
        ['tarif', '▦', 'Matriks tarif'],
        ['struktur', '◫', 'Struktur gaji'],
        ['periode', '◷', 'Periode payroll'],
      ],
    },
    FINANCE: {
      label: 'Finance / Approver',
      pages: [
        ['review', '✓', 'Review & approval'],
        ['periode', '◷', 'Periode payroll'],
      ],
    },
    KARYAWAN: {
      label: 'Karyawan',
      pages: [['slip', '▤', 'Slip gaji']],
    },
  };
  const resources = {
    departemen: { title: 'Departemen', endpoint: 'departemen' },
    jabatan: { title: 'Jabatan', endpoint: 'jabatan' },
    karyawan: { title: 'Karyawan', endpoint: 'karyawan' },
    komponen: { title: 'Komponen gaji', endpoint: 'komponen_gaji' },
    tarif: { title: 'Matriks tarif jabatan', endpoint: 'tarif_gaji_jabatan' },
  };
  const pageTitles = {
    dashboard: 'Dashboard',
    departemen: 'Departemen',
    jabatan: 'Jabatan',
    karyawan: 'Karyawan',
    komponen: 'Komponen gaji',
    tarif: 'Matriks tarif jabatan',
    struktur: 'Struktur gaji karyawan',
    periode: 'Periode payroll',
    review: 'Review & persetujuan',
    slip: 'Portal slip gaji',
  };
  const employeeStatuses = [
    'AKTIF',
    'CUTI',
    'CUTI_DILUAR_TANGGUNGAN',
    'RESIGN',
    'NONAKTIF',
  ];
  const ptkpStatuses = [
    'TK/0', 'TK/1', 'TK/2', 'TK/3',
    'K/0', 'K/1', 'K/2', 'K/3',
  ];
  const taxValidationStatuses = ['VALIDATED', 'UNVALIDATED', 'INVALID'];
  const monthNames = [
    'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
  ];
  let currentUser = null;
  let activePage = '';
  let selectedStructureEmployee = '';
  let payslipRecords = [];

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isChecked(value) {
    if (value === true || value === 1) return true;
    if (value === false || value === 0 || value === null || value === undefined) return false;
    return typeof value === 'string' && ['1', 'true'].includes(value.trim().toLowerCase());
  }

  function formatCurrency(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return value ?? '—';
    return new Intl.NumberFormat('id-ID', {
      style: 'currency',
      currency: 'IDR',
      maximumFractionDigits: 0,
    }).format(number);
  }

  function titleFromKey(key) {
    return key
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replace(/[_-]+/g, ' ')
      .replace(/\b\w/g, (letter) => letter.toUpperCase());
  }

  function formatValue(key, value) {
    if (value === null || value === undefined || value === '') return '—';
    if (key.toLowerCase() === 'id_tarif') return String(value);
    if (/bruto|gaji|nominal|jumlah|potongan|pajak|pph|bpjs|tarif|amount|salary|net/i.test(key)) {
      return formatCurrency(value);
    }
    if (value instanceof Date) return value.toLocaleDateString('id-ID');
    if (typeof value === 'object') return JSON.stringify(value);
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString('id-ID');
    }
    return String(value);
  }

  function tableCellMarkup(key, value) {
    const cellClass = 'max-w-[260px] truncate px-4 py-3.5 text-slate-700';
    if (key.toLowerCase() === 'perlakuan_bpjs') {
      const normalized = String(value).trim().toLowerCase();
      const isIncluded = value === true || normalized === '1' || normalized === 'true';
      const isExcluded = value === false || normalized === '0' || normalized === 'false';
      const label = isIncluded ? 'Ya' : isExcluded ? 'Tidak' : '—';
      const badgeClass = isIncluded
        ? 'bg-emerald-50 text-emerald-700 ring-emerald-600/20'
        : 'bg-slate-100 text-slate-600 ring-slate-500/10';
      return `<td class="${cellClass}" title="${label}"><span class="inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${badgeClass}">${label}</span></td>`;
    }

    const formatted = formatValue(key, value);
    return `<td class="${cellClass}" title="${escapeHtml(formatted)}">${escapeHtml(formatted)}</td>`;
  }

  async function api(url, options = {}) {
    const response = await fetch(`/api${url}`, {
      ...options,
      credentials: 'same-origin',
      headers: {
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
    });
    let payload;
    try {
      payload = await response.json();
    } catch {
      const error = new Error('Server mengirim respons yang bukan JSON valid.');
      error.status = response.status;
      throw error;
    }
    if (!response.ok) {
      if (response.status === 401 && currentUser) showLogin();
      const error = new Error(payload.error || `Permintaan gagal (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  function showLogin() {
    currentUser = null;
    appShell.style.display = 'none';
    loginScreen.style.display = '';
  }

  function enterWorkspace(user) {
    currentUser = user;
    loginScreen.style.display = 'none';
    appShell.style.display = '';
    const role = roles[user.role];
    if (!role) {
      showLogin();
      throw new Error('Peran akun tidak dikenali. Hubungi administrator.');
    }

    const name = user.display_name || user.username;
    const initials = name.trim().split(/\s+/).slice(0, 2).map((part) => part[0] || '').join('').toUpperCase();
    document.getElementById('sidebar-avatar').textContent = initials || 'PM';
    document.getElementById('sidebar-user-name').textContent = name;
    document.getElementById('sidebar-role').textContent = role.label;
    document.getElementById('header-user-name').textContent = name;
    document.getElementById('header-user-role').textContent = role.label;
    activePage = user.role === 'HR' ? 'dashboard' : user.role === 'FINANCE' ? 'review' : 'slip';
    renderNavigation();
    navigate(activePage);
  }

  function notify(message, type = 'success') {
    const stack = document.getElementById('toast-stack');
    const toast = document.createElement('div');
    const color = type === 'error'
      ? 'border-rose-200 bg-rose-50 text-rose-900'
      : 'border-emerald-200 bg-emerald-50 text-emerald-900';
    toast.className = `rounded-xl border px-4 py-3 text-sm shadow-lg ${color}`;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    toast.textContent = message;
    stack.appendChild(toast);
    window.setTimeout(() => toast.remove(), 6000);
  }

  function setConnection(connected, message) {
    const dot = document.getElementById('connection-dot');
    const label = document.getElementById('connection-status');
    dot.className = `h-2 w-2 rounded-full ${connected ? 'bg-emerald-500' : 'bg-rose-500'}`;
    label.textContent = message;
  }

  function showModal(title, content, actions = '') {
    modalTitle.textContent = title;
    modalContent.innerHTML = content;
    modalActions.innerHTML = actions;
    if (!modal.open) modal.showModal();
  }

  function closeModal() {
    if (modal.open) modal.close();
  }

  function renderNavigation() {
    const role = roles[currentUser && currentUser.role];
    if (!role) return;
    navigation.innerHTML = role.pages.map(([id, icon, label]) => `
      <button type="button" data-page="${id}" class="nav-item flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium transition ${
        activePage === id ? 'bg-indigo-50 text-indigo-700' : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
      }">
        <span class="grid h-6 w-6 place-items-center text-base">${icon}</span>
        <span>${label}</span>
        ${activePage === id ? '<span class="ml-auto h-1.5 w-1.5 rounded-full bg-indigo-600"></span>' : ''}
      </button>
    `).join('');
    navigation.querySelectorAll('[data-page]').forEach((button) => {
      button.addEventListener('click', () => navigate(button.dataset.page));
    });
    document.getElementById('sidebar-role').textContent = role.label;
    document.getElementById('page-title').textContent = pageTitles[activePage] || 'PayMatrix';
    document.getElementById('breadcrumb').textContent = `Workspace / ${pageTitles[activePage] || 'PayMatrix'}`;
  }

  function setPage(content, title = pageTitles[activePage]) {
    document.getElementById('page-title').textContent = title;
    document.getElementById('breadcrumb').textContent = `Workspace / ${title}`;
    view.innerHTML = content;
    document.getElementById('sidebar').classList.add('-translate-x-full');
    document.getElementById('sidebar-backdrop').classList.add('hidden');
  }

  async function navigate(page) {
    const role = currentUser && roles[currentUser.role];
    if (!role || !role.pages.some(([id]) => id === page)) return;
    activePage = page;
    renderNavigation();
    try {
      if (page === 'dashboard') await renderDashboard();
      else if (resources[page]) await renderCrudPage(page);
      else if (page === 'struktur') await renderStructurePage(selectedStructureEmployee);
      else if (page === 'periode') await renderPeriodsPage();
      else if (page === 'review') await renderReviewPage();
      else if (page === 'slip') await renderPayslipPage();
      else setPage('<div class="rounded-2xl bg-white p-8 text-slate-500">Halaman tidak ditemukan.</div>');
    } catch (error) {
      notify(error.message, 'error');
      setPage(`<div class="rounded-2xl border border-rose-200 bg-white p-8"><h2 class="font-bold text-rose-800">Data belum dapat dimuat</h2><p class="mt-2 text-sm text-slate-600">${escapeHtml(error.message)}</p><button id="retry-page" class="mt-4 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white">Coba lagi</button></div>`);
      document.getElementById('retry-page').addEventListener('click', () => navigate(activePage));
    }
  }

  function metricCard(label, value, note, icon) {
    return `<article class="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-sm">
      <div class="flex items-start justify-between"><div class="text-sm font-medium text-slate-500">${escapeHtml(label)}</div>
      <span class="grid h-9 w-9 place-items-center rounded-xl bg-indigo-50 text-lg text-indigo-700">${icon}</span></div>
      <div class="mt-5 text-2xl font-extrabold tracking-tight text-slate-900">${escapeHtml(value)}</div>
      <div class="mt-1 text-xs text-slate-400">${escapeHtml(note)}</div>
    </article>`;
  }

  function getValue(row, aliases) {
    const keys = new Map(Object.keys(row || {}).map((key) => [key.toLowerCase(), key]));
    for (const alias of aliases) {
      const key = keys.get(alias.toLowerCase());
      if (key && row[key] !== null && row[key] !== undefined) return row[key];
    }
    return undefined;
  }

  function idOf(row) {
    return getValue(row, [
      'id_periode', 'id_karyawan', 'id_departemen', 'id_jabatan',
      'id_komponen_gaji', 'id_komponen', 'id_tarif', 'id_tarif_gaji_jabatan', 'id',
    ]);
  }

  function tableMarkup(rows, options = {}) {
    if (!rows || rows.length === 0) {
      return '<div class="px-6 py-12 text-center text-sm text-slate-400">Belum ada data untuk ditampilkan.</div>';
    }
    const excluded = /nik|npwp|rekening|bank.?account|ciphertext|password|hash/i;
    let columns = Object.keys(rows[0]).filter((key) =>
      !excluded.test(key) && !/created.?at|updated.?at|password|ciphertext/i.test(key),
    );
    if (options.columns) columns = options.columns.filter((column) => Object.keys(rows[0]).includes(column));
    columns = columns.slice(0, options.maxColumns || 8);
    const heading = options.actions
      ? '<th class="w-32 px-4 py-3 text-right">Aksi</th>'
      : '';
    return `<div class="scrollbar overflow-x-auto"><table class="w-full min-w-[640px] text-left text-sm">
      <thead class="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-400"><tr>
        ${columns.map((key) => `<th class="px-4 py-3">${escapeHtml(titleFromKey(key))}</th>`).join('')}${heading}
      </tr>      </thead>
        <tbody class="divide-y divide-slate-100">${rows.map((row, index) => `<tr class="hover:bg-slate-50/70">
        ${columns.map((key) => tableCellMarkup(key, row[key])).join('')}
          ${options.actions ? `<td class="px-4 py-3 text-right">${options.actions(row, index)}</td>` : ''}
      </tr>`).join('')}</tbody></table></div>`;
  }

  function panel(title, subtitle, content, action = '') {
    return `<section class="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm">
      <div class="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4 md:px-6">
        <div><h2 class="font-bold text-slate-900">${escapeHtml(title)}</h2>${subtitle ? `<p class="mt-1 text-xs text-slate-400">${escapeHtml(subtitle)}</p>` : ''}</div>
        ${action}
      </div>${content}</section>`;
  }

  async function renderDashboard() {
    setPage('<div class="animate-pulse rounded-2xl bg-white p-10 text-sm text-slate-400">Memuat ringkasan payroll…</div>');
    const [employeeResult, periodResult, departmentResult] = await Promise.all([
      api('/karyawan'),
      api('/periode'),
      api('/departemen'),
    ]);
    setConnection(true, 'Database terhubung');
    const employees = employeeResult.data || [];
    const periods = periodResult.data || [];
    const departments = departmentResult.data || [];
    const latestPeriod = periods[0];
    let details = [];
    let detailsError = '';
    if (latestPeriod) {
      const periodId = getValue(latestPeriod, ['id_periode', 'id']);
      if (periodId !== undefined) {
        try {
          details = (await api(`/payroll/detail/${encodeURIComponent(periodId)}`)).data || [];
        } catch (error) {
          detailsError = error.message;
          notify(`Rincian periode tidak dapat dimuat: ${error.message}`, 'error');
        }
      }
    }
    const activeEmployees = employees.filter((row) => {
      const activeFlag = getValue(row, ['status_aktif', 'is_active', 'aktif']);
      const status = String(getValue(row, ['status_karyawan', 'status']) || '').toUpperCase();
      const activeRecord = activeFlag === undefined || activeFlag === true || activeFlag === 1;
      if (status) return activeRecord && ['AKTIF', 'CUTI', 'ACTIVE', 'ON_LEAVE'].includes(status);
      return activeRecord;
    });
    const sum = (aliases) => details.reduce((total, row) => total + (Number(getValue(row, aliases)) || 0), 0);
    const status = latestPeriod ? getValue(latestPeriod, ['status_payroll', 'status']) || '—' : 'Belum ada periode';
    const departmentRows = departments.map((department) => {
      const departmentId = getValue(department, ['id_departemen', 'id']);
      const name = getValue(department, ['nama_departemen', 'nama', 'name']) || `Departemen ${departmentId}`;
      const count = employees.filter((employee) => String(getValue(employee, ['id_departemen', 'department_id'])) === String(departmentId)).length;
      return { departemen: name, jumlah_karyawan: `${count} orang` };
    });
    setPage(`
      <div class="mb-7 flex flex-wrap items-end justify-between gap-4">
        <div><div class="text-sm font-medium text-indigo-600">Ringkasan operasional</div><h2 class="mt-1 text-2xl font-extrabold tracking-tight text-slate-900">Selamat datang di PayMatrix</h2><p class="mt-2 text-sm text-slate-500">Pantau data karyawan dan jalannya payroll dari satu tempat.</p></div>
        <div class="rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm text-slate-500">${latestPeriod ? `Periode aktif: <strong class="text-slate-800">${escapeHtml(formatValue('periode', getValue(latestPeriod, ['bulan', 'month']) || ''))} ${escapeHtml(getValue(latestPeriod, ['tahun', 'year']) || '')}</strong>` : 'Belum ada periode payroll'}</div>
      </div>
      <div class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        ${metricCard('Karyawan aktif', String(activeEmployees.length), `${employees.length} data karyawan tercatat`, '♙')}
        ${metricCard('Status payroll', String(status), latestPeriod ? 'Periode terakhir' : 'Buat periode untuk memulai', '◷')}
        ${metricCard('Total bruto', detailsError ? '—' : formatCurrency(sum(['total_bruto', 'gaji_bruto', 'bruto', 'gross_income'])), 'Berdasarkan detail periode terakhir', '↗')}
        ${metricCard('Total gaji bersih', detailsError ? '—' : formatCurrency(sum(['gaji_bersih', 'total_bersih', 'total_gaji_bersih', 'net_salary'])), 'Berdasarkan detail periode terakhir', '↘')}
      </div>
      <div class="mt-6 grid gap-5 xl:grid-cols-[1.25fr_.75fr]">
        ${panel('Rekap karyawan per departemen', 'Jumlah karyawan pada data master', tableMarkup(departmentRows, { columns: ['departemen', 'jumlah_karyawan'], maxColumns: 2 }))}
        ${panel('Ringkasan periode terakhir', 'Payroll dan kontribusi yang telah dihitung', `<div class="space-y-4 p-5">
          ${[['PPh 21', detailsError ? 'Tidak tersedia' : formatCurrency(sum(['pph21', 'total_pph21', 'potongan_pph21', 'pajak', 'employee_tax']))], ['Kontribusi BPJS perusahaan', detailsError ? 'Tidak tersedia' : formatCurrency(sum(['bpjs_perusahaan', 'total_bpjs_perusahaan', 'kontribusi_bpjs_perusahaan', 'employer_bpjs']))], ['Karyawan dalam detail', detailsError ? '—' : details.length]].map(([label, amount]) => `<div class="flex items-center justify-between border-b border-slate-100 pb-3 last:border-0 last:pb-0"><span class="text-sm text-slate-500">${escapeHtml(label)}</span><strong class="text-sm font-bold text-slate-800">${escapeHtml(amount)}</strong></div>`).join('')}
          <div class="rounded-xl ${detailsError ? 'bg-rose-50 text-rose-800' : 'bg-indigo-50 text-indigo-800'} p-3 text-xs leading-5">${detailsError ? `Rincian payroll gagal dimuat: ${escapeHtml(detailsError)}` : latestPeriod ? `Periode ${escapeHtml(status)}. Buka menu Periode payroll untuk kalkulasi atau lihat detail.` : 'Buat periode payroll terlebih dahulu untuk memulai proses.'}</div>
        </div>`)}
      </div>
      <div class="mt-6">${panel('Periode payroll terbaru', 'Status proses dan akses cepat ke detail', latestPeriod ? tableMarkup([latestPeriod], { maxColumns: 7 }) : '<div class="p-8 text-center text-sm text-slate-400">Belum ada data periode payroll.</div>')}</div>
    `, 'Dashboard');
  }

  async function renderCrudPage(page) {
    const resource = resources[page];
    setPage('<div class="animate-pulse rounded-2xl bg-white p-10 text-sm text-slate-400">Memuat data…</div>');
    const [rowsResponse, schemaResponse] = await Promise.all([
      api(`/${resource.endpoint}`),
      api(`/${resource.endpoint}/schema`),
    ]);
    let formLookups = {};
    if (resource.endpoint === 'karyawan') {
      const [departments, positions] = await Promise.all([api('/departemen'), api('/jabatan')]);
      formLookups = {
        departemen: departments.data || [],
        jabatan: positions.data || [],
      };
    } else if (resource.endpoint === 'tarif_gaji_jabatan') {
      const [positions, components] = await Promise.all([api('/jabatan'), api('/komponen_gaji')]);
      formLookups = {
        jabatan: positions.data || [],
        komponen_gaji: components.data || [],
      };
    }
    const rows = rowsResponse.data || [];
    const schema = schemaResponse.data || [];
    const pk = schema.find((column) => column.primaryKey)?.name || idOf(rows[0] || {});
    const employeeTableColumns = resource.endpoint === 'karyawan'
      ? ['id_karyawan', 'id_departemen', 'id_jabatan', 'nomor_induk_karyawan', 'nama_lengkap', 'agama', 'status_karyawan', 'status_ptkp']
        .map((name) => Object.keys(rows[0] || {}).find((key) => key.toLowerCase() === name))
        .filter(Boolean)
      : undefined;
    const tableOptions = employeeTableColumns
      ? { columns: employeeTableColumns, maxColumns: employeeTableColumns.length }
      : {};
    setPage(`
      <div class="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div><div class="text-sm font-medium text-indigo-600">Data master</div><h2 class="mt-1 text-2xl font-extrabold text-slate-900">${escapeHtml(resource.title)}</h2><p class="mt-2 text-sm text-slate-500">Kelola data ${escapeHtml(resource.title.toLowerCase())} sesuai struktur tabel database.</p></div>
        <button id="add-record" class="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700">＋ Tambah data</button>
      </div>
      ${panel(`Daftar ${resource.title.toLowerCase()}`, `${rows.length} baris ditampilkan · maksimum 500`, `
        <div class="border-b border-slate-100 px-5 py-3"><input id="table-search" type="search" placeholder="Cari data…" class="w-full max-w-sm rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-indigo-400 focus:ring-4 focus:ring-indigo-50"></div>
        <div id="crud-table">${tableMarkup(rows, { ...tableOptions, actions: (row) => `<button data-edit="${escapeHtml(getValue(row, [pk, 'id']))}" class="font-semibold text-indigo-600 hover:text-indigo-800">Ubah</button><button data-delete="${escapeHtml(getValue(row, [pk, 'id']))}" class="ml-3 font-semibold text-rose-600 hover:text-rose-800">Hapus</button>` })}</div>
      `)}
    `);
    const table = document.getElementById('crud-table');
    const drawRows = (filtered) => {
      table.innerHTML = tableMarkup(filtered, { ...tableOptions, actions: (row) => `<button data-edit="${escapeHtml(getValue(row, [pk, 'id']))}" class="font-semibold text-indigo-600 hover:text-indigo-800">Ubah</button><button data-delete="${escapeHtml(getValue(row, [pk, 'id']))}" class="ml-3 font-semibold text-rose-600 hover:text-rose-800">Hapus</button>` });
      table.querySelectorAll('[data-edit]').forEach((button) => button.addEventListener('click', () => {
        const row = rows.find((item) => String(getValue(item, [pk, 'id'])) === button.dataset.edit);
        openRecordForm(resource, schema, row, formLookups);
      }));
      table.querySelectorAll('[data-delete]').forEach((button) => button.addEventListener('click', () => deleteRecord(resource, button.dataset.delete)));
    };
    drawRows(rows);
    document.getElementById('table-search').addEventListener('input', (event) => {
      const query = event.target.value.toLocaleLowerCase('id-ID');
      drawRows(rows.filter((row) => Object.entries(row).some(([key, value]) =>
        !/nik|npwp|rekening|ciphertext/i.test(key) && String(value ?? '').toLocaleLowerCase('id-ID').includes(query),
      )));
    });
    document.getElementById('add-record').addEventListener('click', () => openRecordForm(resource, schema, undefined, formLookups));
  }

  function inputMarkup(column, value, editing, lookups = {}) {
    const name = column.name;
    const normalizedName = name.toLowerCase();
    const type = String(column.type).toLowerCase();
    const required = !column.nullable && !column.hasDefault && !column.identity && !column.computed && !column.primaryKey;
    const label = escapeHtml({
      id_departemen: 'Departemen',
      department_id: 'Departemen',
      id_department: 'Departemen',
      id_jabatan: 'Jabatan',
      position_id: 'Jabatan',
      id_position: 'Jabatan',
      status_ptkp: 'Status PTKP',
    }[normalizedName] || titleFromKey(name));
    const fieldValue = value === null || value === undefined ? '' : String(value).slice(0, type === 'date' ? 10 : undefined);
    const selectClass = 'w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-indigo-400 focus:ring-4 focus:ring-indigo-50';
    const activeStatusFields = ['status_aktif', 'status_bpjs_kesehatan', 'status_bpjs_tk'];
    if (activeStatusFields.includes(normalizedName)) {
      const selectedValue = value === null || value === undefined
        ? ''
        : isChecked(value) ? 'true' : 'false';
      return `<label class="block"><span class="mb-1.5 block text-xs font-semibold text-slate-600">${label}</span><select data-column="${escapeHtml(name)}" data-nullable="${column.nullable}" ${required ? 'required' : ''} class="${selectClass}"><option value="" disabled ${selectedValue ? '' : 'selected'}>Pilih ${label.toLowerCase()}</option><option value="true" ${selectedValue === 'true' ? 'selected' : ''}>Aktif</option><option value="false" ${selectedValue === 'false' ? 'selected' : ''}>Tidak Aktif</option></select></label>`;
    }
    const lookupType = {
      id_departemen: 'departemen',
      department_id: 'departemen',
      id_department: 'departemen',
      id_jabatan: 'jabatan',
      position_id: 'jabatan',
      id_position: 'jabatan',
      id_komponen: 'komponen_gaji',
      id_komponen_gaji: 'komponen_gaji',
    }[normalizedName];
    const foreignKeyOptions = lookupType && {
      rows: lookups[lookupType] || [],
      idAliases: lookupType === 'departemen'
        ? ['id_departemen', 'id', 'department_id', 'id_department']
        : lookupType === 'jabatan'
          ? ['id_jabatan', 'id', 'position_id', 'id_position']
          : ['id_komponen', 'id_komponen_gaji', 'id', 'component_id', 'id_component'],
      labelAliases: lookupType === 'departemen'
        ? ['nama_departemen', 'nama', 'name', 'department_name']
        : lookupType === 'jabatan'
          ? ['nama_jabatan', 'nama', 'name', 'position_name']
          : ['kode_komponen', 'nama_komponen', 'name', 'component_name'],
    };
    if (foreignKeyOptions) {
      const options = foreignKeyOptions.rows.map((row) => {
        const id = getValue(row, foreignKeyOptions.idAliases);
        if (id === undefined) return '';
        const labelValues = foreignKeyOptions.labelAliases
          .map((alias) => getValue(row, [alias]))
          .filter((labelValue) => labelValue !== undefined && labelValue !== null && labelValue !== '');
        const optionLabel = labelValues.length
          ? `${id} - ${labelValues.join(' - ')}`
          : String(id);
        return `<option value="${escapeHtml(id)}" ${String(id) === fieldValue ? 'selected' : ''}>${escapeHtml(optionLabel)}</option>`;
      }).join('');
      const hasCurrentValue = foreignKeyOptions.rows.some((row) =>
        String(getValue(row, foreignKeyOptions.idAliases)) === fieldValue,
      );
      const currentOption = fieldValue && !hasCurrentValue
        ? `<option value="${escapeHtml(fieldValue)}" selected>${escapeHtml(`${fieldValue} - data tidak tersedia`)}</option>`
        : '';
      return `<label class="block"><span class="mb-1.5 block text-xs font-semibold text-slate-600">${label}</span><select data-column="${escapeHtml(name)}" data-nullable="${column.nullable}" ${required ? 'required' : ''} class="${selectClass}"><option value="" ${required ? 'disabled' : ''} ${fieldValue ? '' : 'selected'}>Pilih ${label.toLowerCase()}</option>${currentOption}${options}</select></label>`;
    }
    const componentOptions = {
      jenis_komponen: ['PENGHASILAN', 'POTONGAN'],
      sifat_komponen: ['TETAP', 'TIDAK_TETAP'],
      perlakuan_pajak: ['OBJEK_TERATUR', 'OBJEK_TIDAK_TERATUR', 'NON_OBJEK'],
    }[normalizedName];
    if (componentOptions) {
      const selectedValue = fieldValue.trim().toUpperCase();
      const options = componentOptions.map((option) =>
        `<option value="${option}" ${option === selectedValue ? 'selected' : ''}>${option}</option>`,
      ).join('');
      return `<label class="block"><span class="mb-1.5 block text-xs font-semibold text-slate-600">${label}</span><select data-column="${escapeHtml(name)}" data-nullable="${column.nullable}" ${required ? 'required' : ''} class="${selectClass}"><option value="" ${required ? 'disabled' : ''} ${selectedValue ? '' : 'selected'}>Pilih ${label.toLowerCase()}</option>${options}</select></label>`;
    }
    if (normalizedName === 'status_ptkp') {
      const selectedStatus = fieldValue.trim().toUpperCase();
      const options = ptkpStatuses.map((status) =>
        `<option value="${status}" ${status === selectedStatus ? 'selected' : ''}>${status}</option>`,
      ).join('');
      return `<label class="block"><span class="mb-1.5 block text-xs font-semibold text-slate-600">${label}</span><select data-column="${escapeHtml(name)}" data-nullable="${column.nullable}" ${required ? 'required' : ''} class="${selectClass}"><option value="" ${required ? 'disabled' : ''} ${selectedStatus ? '' : 'selected'}>Pilih status PTKP</option>${options}</select></label>`;
    }
    if (normalizedName === 'status_validasi_pajak') {
      const selectedStatus = fieldValue.trim().toUpperCase();
      const options = taxValidationStatuses.map((status) =>
        `<option value="${status}" ${status === selectedStatus ? 'selected' : ''}>${status}</option>`,
      ).join('');
      return `<label class="block"><span class="mb-1.5 block text-xs font-semibold text-slate-600">${label}</span><select data-column="${escapeHtml(name)}" data-nullable="${column.nullable}" ${required ? 'required' : ''} class="${selectClass}"><option value="" ${required ? 'disabled' : ''} ${selectedStatus ? '' : 'selected'}>Pilih status validasi pajak</option>${options}</select></label>`;
    }
    if (normalizedName === 'metode_pajak') {
      const methods = ['GROSS', 'GROSS_UP', 'NET'];
      const selectedMethod = fieldValue.trim().toUpperCase();
      const options = methods.map((method) =>
        `<option value="${method}" ${method === selectedMethod ? 'selected' : ''}>${method}</option>`,
      ).join('');
      return `<label class="block"><span class="mb-1.5 block text-xs font-semibold text-slate-600">${label}</span><select data-column="${escapeHtml(name)}" data-nullable="${column.nullable}" ${required ? 'required' : ''} class="${selectClass}"><option value="" disabled ${selectedMethod ? '' : 'selected'}>Pilih metode pajak</option>${options}</select></label>`;
    }
    if (name.toLowerCase() === 'status_karyawan') {
      const selectedStatus = fieldValue.trim().toUpperCase();
      const options = employeeStatuses.map((status) =>
        `<option value="${status}" ${status === selectedStatus ? 'selected' : ''}>${status.replace(/_/g, ' ')}</option>`,
      ).join('');
      return `<label class="block"><span class="mb-1.5 block text-xs font-semibold text-slate-600">${label}</span><select data-column="${escapeHtml(name)}" data-nullable="${column.nullable}" ${required ? 'required' : ''} class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-indigo-400 focus:ring-4 focus:ring-indigo-50"><option value="" disabled ${selectedStatus ? '' : 'selected'}>Pilih status karyawan</option>${options}</select></label>`;
    }
    if (type === 'bit' || normalizedName === 'is_aktif') {
      return `<label class="flex items-center gap-3 rounded-xl border border-slate-200 px-4 py-3"><input type="checkbox" data-column="${escapeHtml(name)}" ${isChecked(value) ? 'checked' : ''} class="h-4 w-4 accent-indigo-600"><span class="text-sm font-medium text-slate-700">${label}</span></label>`;
    }
    if (type === 'date' || type.includes('datetime')) {
      return `<label class="block"><span class="mb-1.5 block text-xs font-semibold text-slate-600">${label}</span><input type="${type.includes('time') ? 'datetime-local' : 'date'}" data-column="${escapeHtml(name)}" data-nullable="${column.nullable}" value="${escapeHtml(fieldValue)}" ${required ? 'required' : ''} class="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-indigo-400 focus:ring-4 focus:ring-indigo-50"></label>`;
    }
    const largeText = /text|ntext/.test(type) || column.maxLength > 500;
    if (largeText) {
      return `<label class="block"><span class="mb-1.5 block text-xs font-semibold text-slate-600">${label}</span><textarea data-column="${escapeHtml(name)}" data-nullable="${column.nullable}" ${required ? 'required' : ''} rows="3" class="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-indigo-400 focus:ring-4 focus:ring-indigo-50">${escapeHtml(fieldValue)}</textarea></label>`;
    }
    return `<label class="block"><span class="mb-1.5 block text-xs font-semibold text-slate-600">${label}</span><input type="text" inputmode="${/int|decimal|numeric|money|float|real/.test(type) ? 'decimal' : 'text'}" data-column="${escapeHtml(name)}" data-nullable="${column.nullable}" value="${escapeHtml(fieldValue)}" ${required ? 'required' : ''} class="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-indigo-400 focus:ring-4 focus:ring-indigo-50"></label>`;
  }

  function openRecordForm(resource, schema, record, lookups = {}) {
    const editing = Boolean(record);
    const fields = schema.filter((column) =>
      column.writable &&
      !(editing && column.primaryKey) &&
      !/created.?at|updated.?at/i.test(column.name),
    );
    const form = `<form id="record-form" class="grid gap-4 sm:grid-cols-2">${fields.map((column) =>
      inputMarkup(column, record?.[column.name], editing, lookups),
    ).join('')}</form><p class="mt-4 text-xs leading-5 text-slate-400">Kolom dan aturan validasi mengikuti skema SQL Server. Kolom sensitif tidak ditampilkan pada tabel umum.</p>`;
    const actions = `<button type="button" id="cancel-form" class="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-50">Batal</button><button type="submit" form="record-form" class="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">${editing ? 'Simpan perubahan' : 'Simpan data'}</button>`;
    showModal(`${editing ? 'Ubah' : 'Tambah'} ${resource.title.toLowerCase()}`, form, actions);
    document.getElementById('cancel-form').addEventListener('click', closeModal);
    document.getElementById('record-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const body = {};
      event.currentTarget.querySelectorAll('[data-column]').forEach((input) => {
        const name = input.dataset.column;
        if (input.type === 'checkbox') {
          body[name] = input.checked === true;
          return;
        }
        if (['status_aktif', 'status_bpjs_kesehatan', 'status_bpjs_tk'].includes(name.toLowerCase())) {
          body[name] = input.value === 'true';
          return;
        }
        if (editing) body[name] = input.value === '' && input.dataset.nullable === 'true' ? null : input.value;
        else if (input.value !== '') body[name] = input.value;
      });
      try {
        await api(`/${resource.endpoint}${editing ? `/${encodeURIComponent(idOf(record))}` : ''}`, {
          method: editing ? 'PUT' : 'POST',
          body: JSON.stringify(body),
        });
        closeModal();
        notify(`${resource.title} berhasil ${editing ? 'diperbarui' : 'ditambahkan'}.`);
        await navigate(activePage);
      } catch (error) {
        notify(error.message, 'error');
      }
    });
  }

  async function deleteRecord(resource, id) {
    if (!window.confirm(`Hapus data ${resource.title.toLowerCase()} ini? Jika tabel memiliki kolom aktif, data akan dinonaktifkan.`)) return;
    try {
      const result = await api(`/${resource.endpoint}/${encodeURIComponent(id)}`, { method: 'DELETE' });
      notify(result.message || 'Data berhasil dihapus.');
      await navigate(activePage);
    } catch (error) {
      notify(error.message, 'error');
    }
  }

  function employeeLabel(employee) {
    const name = getValue(employee, ['nama_karyawan', 'nama_lengkap', 'nama', 'full_name']) || 'Tanpa nama';
    const number = getValue(employee, [
      'nomor_karyawan',
      'nomor_induk_karyawan',
      'no_induk_karyawan',
      'no_karyawan',
      'employee_number',
    ]) || idOf(employee);
    return `${name}${number ? ` · ${number}` : ''}`;
  }

  async function loadEmployees() {
    const response = await api('/karyawan');
    return response.data || [];
  }

  async function renderStructurePage(selectedEmployeeId = '') {
    setPage('<div class="animate-pulse rounded-2xl bg-white p-10 text-sm text-slate-400">Memuat struktur gaji…</div>');
    const employees = await loadEmployees();
    const employeeId = selectedEmployeeId || (employees[0] ? String(idOf(employees[0])) : '');
    selectedStructureEmployee = employeeId;
    let structures = [];
    let components = [];
    let componentSchema = [];
    if (employeeId) {
      structures = (await api(`/struktur-gaji/${encodeURIComponent(employeeId)}`)).data || [];
    }
    const [componentResponse, structureSchemaResponse] = await Promise.all([
      api('/komponen_gaji'),
      api('/struktur-gaji/schema'),
    ]);
    components = componentResponse.data || [];
    componentSchema = structureSchemaResponse.data || [];
    const employeeOptions = employees.map((employee) => `<option value="${escapeHtml(idOf(employee))}" ${String(idOf(employee)) === employeeId ? 'selected' : ''}>${escapeHtml(employeeLabel(employee))}</option>`).join('');
    setPage(`
      <div class="mb-6"><div class="text-sm font-medium text-indigo-600">Data penghasilan</div><h2 class="mt-1 text-2xl font-extrabold text-slate-900">Struktur gaji karyawan</h2><p class="mt-2 text-sm text-slate-500">Lihat komponen aktif, tambahkan komponen insidental, atau tetapkan tarif dari matriks.</p></div>
      ${panel('Pilih karyawan', 'Struktur dimuat dari view vw_struktur_gaji_aktif', `<div class="flex flex-wrap items-center gap-3 p-5">
        <select id="structure-employee" class="min-w-[260px] flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none focus:border-indigo-400">${employeeOptions || '<option value="">Belum ada data karyawan</option>'}</select>
        <button id="auto-assign" ${employeeId ? '' : 'disabled'} class="rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-2.5 text-sm font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-50">Auto-assign dari matriks</button>
        <button id="auto-assign-all" class="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-semibold text-emerald-700 hover:bg-emerald-100 disabled:cursor-wait disabled:opacity-50">Auto-assign Semua Karyawan</button>
        <button id="manual-component" ${employeeId ? '' : 'disabled'} class="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50">＋ Tambah komponen</button>
      </div>`)}
      <div class="mt-5">${panel('Komponen gaji aktif', `${structures.length} komponen ditampilkan`, tableMarkup(structures))}</div>
    `);
    document.getElementById('structure-employee')?.addEventListener('change', (event) => renderStructurePage(event.target.value));
    document.getElementById('auto-assign')?.addEventListener('click', async () => {
      if (!window.confirm('Jalankan auto-assign berdasarkan jabatan dan masa kerja karyawan ini?')) return;
      try {
        const result = await api(`/struktur-gaji/auto-assign/${encodeURIComponent(employeeId)}`, { method: 'POST' });
        notify(result.message || 'Auto-assign selesai.');
        await renderStructurePage(employeeId);
      } catch (error) {
        notify(error.message, 'error');
      }
    });
    document.getElementById('auto-assign-all')?.addEventListener('click', async (event) => {
      if (!window.confirm('Jalankan auto-assign struktur gaji untuk seluruh karyawan aktif?')) return;
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const result = await api('/struktur-gaji/assign-all', { method: 'POST' });
        notify(result.message || 'Auto-assign untuk seluruh karyawan aktif selesai.');
        await renderStructurePage(employeeId);
      } catch (error) {
        notify(error.message, 'error');
      } finally {
        button.disabled = false;
      }
    });
    document.getElementById('manual-component')?.addEventListener('click', () =>
      openManualComponentForm(employeeId, components, componentSchema),
    );
  }

  function openManualComponentForm(employeeId, components, schema) {
    const componentName = (component) => getValue(component, ['nama_komponen', 'nama', 'name']) || idOf(component);
    const componentOptions = components.map((component) => `<option value="${escapeHtml(idOf(component))}">${escapeHtml(componentName(component))}</option>`).join('');
    const dateColumn = schema.find((column) => ['tanggal_mulai', 'tanggal_berlaku', 'tanggal_efektif', 'berlaku_mulai', 'effective_from', 'effectivefrom'].includes(column.name.toLowerCase()));
    showModal('Tambah komponen insidental', `
      <form id="manual-form" class="grid gap-4 sm:grid-cols-2">
        <label class="block sm:col-span-2"><span class="mb-1.5 block text-xs font-semibold text-slate-600">Komponen gaji</span><select id="manual-component-id" required class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm">${componentOptions}</select></label>
        <label class="block"><span class="mb-1.5 block text-xs font-semibold text-slate-600">Nominal (IDR)</span><input id="manual-amount" required inputmode="decimal" type="text" class="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm outline-none focus:border-indigo-400" placeholder="Contoh: 500000"></label>
        ${dateColumn ? `<label class="block"><span class="mb-1.5 block text-xs font-semibold text-slate-600">Tanggal efektif</span><input id="manual-date" type="date" ${!dateColumn.nullable && !dateColumn.hasDefault ? 'required' : ''} class="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"></label>` : ''}
      </form>
      <p class="mt-4 text-xs leading-5 text-slate-400">Nilai disimpan ke tabel struktur_gaji_karyawan. Perlakuan pajak dan BPJS mengikuti konfigurasi komponen.</p>
    `, '<button id="cancel-manual" class="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600">Batal</button><button type="submit" form="manual-form" class="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white">Simpan komponen</button>');
    document.getElementById('cancel-manual').addEventListener('click', closeModal);
    document.getElementById('manual-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const body = {
        id_karyawan: employeeId,
        id_komponen_gaji: document.getElementById('manual-component-id').value,
        nominal: document.getElementById('manual-amount').value,
      };
      if (dateColumn && document.getElementById('manual-date').value) {
        body.tanggal_mulai = document.getElementById('manual-date').value;
      }
      try {
        const result = await api('/struktur-gaji', { method: 'POST', body: JSON.stringify(body) });
        closeModal();
        notify(result.message || 'Komponen berhasil ditambahkan.');
        await renderStructurePage(employeeId);
      } catch (error) {
        notify(error.message, 'error');
      }
    });
  }

  function periodId(row) {
    return getValue(row, ['id_periode', 'id']);
  }

  async function renderPeriodsPage() {
    const [result, schemaResult] = await Promise.all([
      api('/periode'),
      api('/periode/schema'),
    ]);
    const periods = result.data || [];
    const periodSchema = schemaResult.data || [];
    const schemaNames = new Set(periodSchema.map((column) => column.name.toLowerCase()));
    const dateColumns = [
      ['Mulai', ['tanggal_mulai', 'tanggal_awal', 'period_start', 'start_date']],
      ['Selesai', ['tanggal_selesai', 'tanggal_akhir', 'period_end', 'end_date']],
      ['Tanggal bayar', ['tanggal_pembayaran', 'tanggal_bayar', 'payment_date']],
    ].filter(([, aliases]) => aliases.some((alias) => schemaNames.has(alias)));
    const hasTaxVersion = schemaNames.has('versi_aturan_pajak') || schemaNames.has('tax_rule_version');
    const hasApprovalDate = schemaNames.has('tanggal_persetujuan') || schemaNames.has('approved_at');
    const columnCount = 2 + dateColumns.length + Number(hasTaxVersion) + Number(hasApprovalDate) + 1;
    setPage(`
      <div class="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div><div class="text-sm font-medium text-indigo-600">Operasional</div><h2 class="mt-1 text-2xl font-extrabold text-slate-900">Periode payroll</h2><p class="mt-2 text-sm text-slate-500">Buat periode DRAFT, jalankan kalkulasi, lalu periksa hasilnya.</p></div>
        ${currentUser.role === 'HR' ? '<button id="create-period" class="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-indigo-700">＋ Buat periode</button>' : ''}
      </div>
      ${panel('Daftar periode', `${periods.length} periode`, `<div class="scrollbar overflow-x-auto"><table class="w-full min-w-[700px] text-left text-sm">
        <thead class="bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-400"><tr>
          <th class="px-4 py-3">Periode</th>
          ${dateColumns.map(([label]) => `<th class="px-4 py-3">${escapeHtml(label)}</th>`).join('')}
          ${hasTaxVersion ? '<th class="px-4 py-3">Versi aturan pajak</th>' : ''}
          ${hasApprovalDate ? '<th class="px-4 py-3">Tanggal persetujuan</th>' : ''}
          <th class="px-4 py-3">Status</th><th class="px-4 py-3 text-right">Aksi</th>
        </tr></thead>
        <tbody class="divide-y divide-slate-100">${periods.length ? periods.map((row) => {
          const month = getValue(row, ['bulan', 'month']);
          const year = getValue(row, ['tahun', 'year']);
          const state = String(getValue(row, ['status_payroll', 'status']) || '—').toUpperCase();
          const label = getValue(row, ['kode_periode', 'period_code', 'code']) || [month, year].filter(Boolean).join(' / ') || periodId(row);
          const dateCells = dateColumns.map(([, aliases]) => `<td class="px-4 py-3.5 text-slate-600">${escapeHtml(formatValue(aliases[0], getValue(row, aliases)))}</td>`).join('');
          const taxVersionCell = hasTaxVersion ? `<td class="px-4 py-3.5 text-slate-600">${escapeHtml(getValue(row, ['versi_aturan_pajak', 'tax_rule_version']) || '—')}</td>` : '';
          const approvalDateCell = hasApprovalDate ? `<td class="px-4 py-3.5 text-slate-600">${escapeHtml(formatValue('tanggal_persetujuan', getValue(row, ['tanggal_persetujuan', 'approved_at'])))}</td>` : '';
          const canApplyThr = currentUser.role === 'FINANCE' && ['DRAFT', 'CALCULATED'].includes(state);
          const thrActions = canApplyThr
            ? `<button data-apply-thr="MUSLIM" data-period-id="${escapeHtml(periodId(row))}" class="ml-3 font-semibold text-emerald-700 hover:text-emerald-900">Terapkan THR Muslim</button><button data-apply-thr="NON_MUSLIM" data-period-id="${escapeHtml(periodId(row))}" class="ml-3 font-semibold text-emerald-700 hover:text-emerald-900">Terapkan THR Non-Muslim</button>`
            : '';
          return `<tr><td class="px-4 py-3.5 font-semibold text-slate-800">${escapeHtml(label)}</td>${dateCells}${taxVersionCell}${approvalDateCell}<td class="px-4 py-3.5"><span class="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600">${escapeHtml(state)}</span></td><td class="px-4 py-3.5 text-right">${currentUser.role === 'HR' ? `<button data-calculate="${escapeHtml(periodId(row))}" class="font-semibold text-indigo-600 hover:text-indigo-800">Hitung</button>` : ''}${thrActions}<button data-period-detail="${escapeHtml(periodId(row))}" class="ml-3 font-semibold text-slate-600 hover:text-slate-900">Detail</button></td></tr>`;
        }).join('') : `<tr><td colspan="${columnCount}" class="px-4 py-12 text-center text-slate-400">Belum ada periode payroll.</td></tr>`}</tbody>
      </table></div>`)}
    `);
    document.getElementById('create-period')?.addEventListener('click', () => openPeriodForm(periodSchema, periods));
    view.querySelectorAll('[data-calculate]').forEach((button) => button.addEventListener('click', () => calculatePeriod(button.dataset.calculate)));
    view.querySelectorAll('[data-apply-thr]').forEach((button) => button.addEventListener('click', () =>
      applyThr(button.dataset.periodId, button.dataset.applyThr),
    ));
    view.querySelectorAll('[data-period-detail]').forEach((button) => button.addEventListener('click', () => showPayrollDetails(button.dataset.periodDetail)));
  }

  async function openPeriodForm(schema, periods) {
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth() + 1;
    const start = `${year}-${String(month).padStart(2, '0')}-01`;
    const last = new Date(year, month, 0).getDate();
    const end = `${year}-${String(month).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
    const findSchemaColumn = (aliases) => schema.find((column) =>
      aliases.includes(column.name.toLowerCase()),
    );
    const startColumn = findSchemaColumn(['tanggal_mulai', 'tanggal_awal', 'period_start', 'start_date']);
    const endColumn = findSchemaColumn(['tanggal_selesai', 'tanggal_akhir', 'period_end', 'end_date']);
    const paymentColumn = findSchemaColumn(['tanggal_pembayaran', 'tanggal_bayar', 'payment_date']);
    const versionColumn = findSchemaColumn(['versi_aturan_pajak', 'tax_rule_version', 'taxruleversion']);
    const versions = [...new Set(periods
      .map((period) => getValue(period, ['versi_aturan_pajak', 'tax_rule_version']))
      .filter(Boolean)
      .map(String))];
    const versionRequired = versionColumn && !versionColumn.nullable && !versionColumn.hasDefault;
    const versionField = versionColumn
      ? versions.length
        ? `<label class="block sm:col-span-2"><span class="mb-1.5 block text-xs font-semibold text-slate-600">Versi aturan pajak</span><select id="period-tax-version" ${versionRequired ? 'required' : ''} class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm"><option value="">Pilih versi aturan yang sudah tersedia</option>${versions.map((version) => `<option value="${escapeHtml(version)}">${escapeHtml(version)}</option>`).join('')}</select></label>`
        : `<label class="block sm:col-span-2"><span class="mb-1.5 block text-xs font-semibold text-slate-600">Versi aturan pajak</span><input id="period-tax-version" type="text" ${versionRequired ? 'required' : ''} class="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm" placeholder="Masukkan kode versi aturan yang telah diverifikasi"></label>`
      : '';
    showModal('Buat periode payroll', `
      <form id="period-form" class="grid gap-4 sm:grid-cols-2">
        <label><span class="mb-1.5 block text-xs font-semibold text-slate-600">Tahun</span><input id="period-year" type="number" min="2000" max="2200" value="${year}" required class="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"></label>
        <label><span class="mb-1.5 block text-xs font-semibold text-slate-600">Bulan</span><select id="period-month" required class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm">${Array.from({ length: 12 }, (_, index) => `<option value="${index + 1}" ${index + 1 === month ? 'selected' : ''}>${new Intl.DateTimeFormat('id-ID', { month: 'long' }).format(new Date(2026, index, 1))}</option>`).join('')}</select></label>
        ${startColumn ? `<label><span class="mb-1.5 block text-xs font-semibold text-slate-600">Tanggal mulai</span><input id="period-start" type="date" value="${start}" ${!startColumn.nullable && !startColumn.hasDefault ? 'required' : ''} class="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"></label>` : ''}
        ${endColumn ? `<label><span class="mb-1.5 block text-xs font-semibold text-slate-600">Tanggal selesai</span><input id="period-end" type="date" value="${end}" ${!endColumn.nullable && !endColumn.hasDefault ? 'required' : ''} class="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"></label>` : ''}
        ${paymentColumn ? `<label class="sm:col-span-2"><span class="mb-1.5 block text-xs font-semibold text-slate-600">Tanggal pembayaran <span class="font-normal text-slate-400">(opsional)</span></span><input id="period-payment" type="date" class="w-full rounded-xl border border-slate-200 px-3 py-2.5 text-sm"></label>` : ''}
        ${versionField}
      </form><p class="mt-4 text-xs leading-5 text-slate-400">Periode baru dibuat dengan status DRAFT. Pilih hanya versi aturan pajak yang sudah disetujui organisasi.</p>
    `, '<button id="cancel-period" class="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600">Batal</button><button type="submit" form="period-form" class="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white">Buat periode</button>');
    document.getElementById('cancel-period').addEventListener('click', closeModal);
    document.getElementById('period-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const body = {
        year: Number(document.getElementById('period-year').value),
        month: Number(document.getElementById('period-month').value),
        startDate: document.getElementById('period-start')?.value || undefined,
        endDate: document.getElementById('period-end')?.value || undefined,
        paymentDate: document.getElementById('period-payment')?.value || undefined,
        taxRuleVersion: document.getElementById('period-tax-version')?.value || undefined,
      };
      try {
        const result = await api('/periode', { method: 'POST', body: JSON.stringify(body) });
        closeModal();
        notify(result.message || 'Periode berhasil dibuat.');
        await renderPeriodsPage();
      } catch (error) {
        notify(error.message, 'error');
      }
    });
  }

  async function calculatePeriod(id) {
    if (!window.confirm('Jalankan stored procedure kalkulasi untuk periode ini?')) return;
    try {
      const result = await api(`/payroll/hitung/${encodeURIComponent(id)}`, { method: 'POST' });
      notify(result.message || 'Kalkulasi payroll selesai.');
      await renderPeriodsPage();
    } catch (error) {
      notify(error.message, 'error');
    }
  }

  async function applyThr(id, type) {
    const groupLabel = type === 'MUSLIM' ? 'Muslim' : 'Non-Muslim';
    if (!window.confirm(`Terapkan komponen THR ${groupLabel} pada periode ini? Jika periode sudah CALCULATED, hasil payroll akan dihitung ulang.`)) return;
    try {
      const result = await api('/payroll/apply-thr', {
        method: 'POST',
        body: JSON.stringify({ id_periode: id, jenis_thr: type }),
      });
      notify(result.message || `THR ${groupLabel} berhasil diterapkan.`);
      await renderPeriodsPage();
    } catch (error) {
      notify(error.message, 'error');
    }
  }

  async function approvePayroll(id) {
    if (!window.confirm('Setujui dan kunci payroll? Trigger database akan berjalan dan slip gaji dapat diterbitkan.')) return;
    try {
      const result = await api(`/payroll/approve/${encodeURIComponent(id)}`, { method: 'POST' });
      notify(result.message || 'Payroll berhasil disetujui.');
      closeModal();
      await navigate(activePage);
    } catch (error) {
      notify(error.message, 'error');
    }
  }

  async function showPayrollDetails(id, canApprove = false) {
    try {
      const result = await api(`/payroll/detail/${encodeURIComponent(id)}`);
      const rows = result.data || [];
      const summaryFields = [
        'nama_karyawan', 'nomor_karyawan', 'nomor_induk_karyawan', 'nama_departemen', 'nama_jabatan',
        'total_bruto', 'gaji_bruto', 'bruto', 'gross_income', 'pph21', 'employee_tax', 'potongan_pph21',
        'bpjs_karyawan', 'employee_bpjs', 'potongan_bpjs_karyawan', 'bpjs_perusahaan',
        'kontribusi_bpjs_perusahaan', 'employer_bpjs', 'potongan', 'gaji_bersih',
        'total_gaji_bersih', 'net_salary',
      ];
      const columns = rows[0] ? Object.keys(rows[0]).filter((key) =>
        summaryFields.some((candidate) => candidate.toLowerCase() === key.toLowerCase()) &&
        !/id_|nik|npwp/i.test(key),
      ) : [];
      const body = panel('Rincian payroll per karyawan', `${rows.length} baris hasil kalkulasi`, tableMarkup(rows, { columns, maxColumns: 10 }));
      const actions = canApprove
        ? `<button id="approve-payroll" class="rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-700">Setujui & terbitkan slip</button>`
        : '';
      showModal(`Detail payroll · ${id}`, body, `${actions}<button id="close-details" class="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600">Tutup</button>`);
      document.getElementById('close-details').addEventListener('click', closeModal);
      document.getElementById('approve-payroll')?.addEventListener('click', () => approvePayroll(id));
    } catch (error) {
      notify(error.message, 'error');
    }
  }

  async function renderReviewPage() {
    const periods = (await api('/periode')).data || [];
    const options = periods.map((period) => {
      const id = periodId(period);
      const label = `${getValue(period, ['bulan', 'month']) || ''} ${getValue(period, ['tahun', 'year']) || ''} · ${String(getValue(period, ['status_payroll', 'status']) || '—').toUpperCase()}`;
      return `<option value="${escapeHtml(id)}">${escapeHtml(label)}</option>`;
    }).join('');
    setPage(`
      <div class="mb-6"><div class="text-sm font-medium text-indigo-600">Finance / Approver</div><h2 class="mt-1 text-2xl font-extrabold text-slate-900">Review & persetujuan payroll</h2><p class="mt-2 text-sm text-slate-500">Periksa rincian hasil kalkulasi sebelum persetujuan memicu trigger slip gaji.</p></div>
      ${panel('Pilih periode', 'Hanya periode CALCULATED atau REVIEWED yang dapat disetujui', `<div class="flex flex-wrap gap-3 p-5">
        <select id="review-period" class="min-w-[260px] flex-1 rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm">${options || '<option value="">Belum ada periode</option>'}</select>
        <button id="load-review" ${periods.length ? '' : 'disabled'} class="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">Tampilkan hasil</button>
        <button id="approve-review" ${periods.length ? '' : 'disabled'} class="rounded-xl bg-violet-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-violet-700 disabled:cursor-not-allowed disabled:opacity-50">Approve & Lock Payroll</button>
      </div>`)}
      <div id="review-results" class="mt-5"></div>
    `);
    document.getElementById('load-review').addEventListener('click', async () => {
      const id = document.getElementById('review-period').value;
      if (id) await showPayrollDetails(id, true);
    });
    document.getElementById('approve-review').addEventListener('click', async () => {
      const id = document.getElementById('review-period').value;
      if (id) await approvePayroll(id);
    });
    if (periods.length) {
      const id = document.getElementById('review-period').value;
      const summary = await api(`/payroll/detail/${encodeURIComponent(id)}`);
      document.getElementById('review-results').innerHTML = panel('Hasil sementara', `${(summary.data || []).length} karyawan`, tableMarkup(summary.data || [], { maxColumns: 8 }));
    }
  }

  async function renderPayslipPage() {
    const employeeId = currentUser && currentUser.id_karyawan;
    if (!employeeId) {
      setPage('<div class="rounded-2xl border border-amber-200 bg-white p-6 text-sm text-amber-800">Akun Anda belum terhubung ke data karyawan.</div>');
      return;
    }
    payslipRecords = [];
    setPage(`
      <div class="mb-6"><div class="text-sm font-medium text-indigo-600">Portal karyawan</div><h2 class="mt-1 text-2xl font-extrabold text-slate-900">Slip gaji</h2><p class="mt-2 text-sm text-slate-500">Berikut slip gaji milik ${escapeHtml(currentUser.display_name || currentUser.username)}.</p></div>
      ${panel('Slip milik Anda', 'Data diambil dari vw_laporan_slip_gaji. Anda hanya dapat melihat slip yang terhubung ke akun ini.', '')}
      <div class="mt-5 flex flex-wrap gap-4 rounded-2xl border border-slate-200 bg-white p-5">
        <label class="min-w-[180px] flex-1"><span class="mb-1.5 block text-xs font-semibold text-slate-600">Pilih Tahun</span><select id="payslip-year" class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm"><option value="">Semua tahun</option></select></label>
        <label class="min-w-[180px] flex-1"><span class="mb-1.5 block text-xs font-semibold text-slate-600">Pilih Bulan</span><select id="payslip-month" class="w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm"><option value="">Semua bulan</option>${monthNames.map((month, index) => `<option value="${index + 1}">${month}</option>`).join('')}</select></label>
      </div>
      <div id="payslip-list" class="mt-5"></div>
    `);
    document.getElementById('payslip-year').addEventListener('change', renderFilteredPayslips);
    document.getElementById('payslip-month').addEventListener('change', renderFilteredPayslips);
    await loadPayslips();
  }

  async function loadPayslips() {
    const employeeId = currentUser && currentUser.id_karyawan;
    if (!employeeId) return;
    try {
      const result = await api(`/slip-gaji/${encodeURIComponent(employeeId)}`);
      payslipRecords = result.data || [];
      const years = [...new Set(payslipRecords
        .map((slip) => String(getValue(slip, ['tahun', 'year']) ?? ''))
        .filter((year) => /^\d{4}$/.test(year)))].sort((a, b) => Number(b) - Number(a));
      const yearSelect = document.getElementById('payslip-year');
      if (!yearSelect) return;
      yearSelect.innerHTML = `<option value="">Semua tahun</option>${years.map((year) => `<option value="${escapeHtml(year)}">${escapeHtml(year)}</option>`).join('')}`;
      renderFilteredPayslips();
    } catch (error) {
      notify(error.message, 'error');
      const list = document.getElementById('payslip-list');
      if (list) list.innerHTML = `<div class="rounded-2xl border border-rose-200 bg-white p-5 text-sm text-rose-700">${escapeHtml(error.message)}</div>`;
    }
  }

  function renderFilteredPayslips() {
    const list = document.getElementById('payslip-list');
    const yearSelect = document.getElementById('payslip-year');
    const monthSelect = document.getElementById('payslip-month');
    if (!list || !yearSelect || !monthSelect) return;
    const selectedYear = yearSelect.value;
    const selectedMonth = monthSelect.value;
    const slips = payslipRecords.filter((slip) => {
      const year = String(getValue(slip, ['tahun', 'year']) ?? '');
      const month = String(getValue(slip, ['bulan', 'month']) ?? '');
      return (!selectedYear || year === selectedYear) &&
        (!selectedMonth || Number(month) === Number(selectedMonth));
    });
    list.innerHTML = panel('Slip tersedia', `${slips.length} slip`, tableMarkup(slips, {
      actions: (row, index) => `<button data-slip="${index}" class="font-semibold text-indigo-600 hover:text-indigo-800">Lihat & cetak</button>`,
    }));
    list.querySelectorAll('[data-slip]').forEach((button) => button.addEventListener('click', () =>
      openPayslip(slips[Number(button.dataset.slip)]),
    ));
  }

  function openPayslip(slip) {
    const hidden = /^(id_|nik|npwp|ciphertext|password|hash)/i;
    const fields = Object.entries(slip).filter(([key, value]) => !hidden.test(key) && value !== null && value !== undefined && value !== '');
    const employeeName = getValue(slip, ['nama_karyawan', 'nama_lengkap', 'nama']) || 'Karyawan';
    const period = getValue(slip, ['periode', 'nama_periode', 'kode_periode', 'bulan']) || 'Slip gaji';
    showModal('Slip gaji', `
      <article class="mx-auto max-w-[650px] rounded-xl border border-slate-200 p-6" id="print-slip">
        <div class="flex items-start justify-between border-b border-slate-200 pb-5">
          <div><div class="brand text-xl font-extrabold text-indigo-700">PayMatrix</div><div class="mt-1 text-xs text-slate-500">Informasi penggajian karyawan</div></div>
          <div class="text-right"><div class="text-sm font-bold text-slate-900">${escapeHtml(titleFromKey(String(period)))}</div><div class="mt-1 text-xs text-slate-500">Diterbitkan: ${escapeHtml(new Date().toLocaleDateString('id-ID'))}</div></div>
        </div>
        <div class="py-5"><div class="text-xs font-semibold uppercase tracking-wider text-slate-400">Penerima</div><div class="mt-1 text-lg font-bold text-slate-900">${escapeHtml(employeeName)}</div><div class="mt-1 text-xs text-slate-500">${escapeHtml(getValue(slip, ['nomor_karyawan', 'no_karyawan', 'employee_number']) || '')}</div></div>
        <div class="divide-y divide-slate-100 border-y border-slate-200">
          ${fields.map(([key, value]) => `<div class="flex items-start justify-between gap-4 py-3"><span class="text-sm text-slate-500">${escapeHtml(titleFromKey(key))}</span><span class="max-w-[60%] text-right text-sm font-semibold text-slate-800">${escapeHtml(formatValue(key, value))}</span></div>`).join('')}
        </div>
        <div class="mt-5 text-[11px] leading-5 text-slate-400">Slip gaji ini diterbitkan oleh sistem berdasarkan data payroll yang tercatat.</div>
      </article>
    `, '<button id="modal-print" class="rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white">Cetak / Simpan PDF</button><button id="modal-close-slip" class="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600">Tutup</button>');
    document.getElementById('modal-print').addEventListener('click', () => window.print());
    document.getElementById('modal-close-slip').addEventListener('click', closeModal);
  }

  document.getElementById('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = document.getElementById('login-submit');
    const errorBox = document.getElementById('login-error');
    const username = form.elements.username.value;
    const password = form.elements.password.value;
    errorBox.textContent = '';
    errorBox.classList.add('hidden');
    submit.disabled = true;
    submit.textContent = 'Memeriksa...';
    try {
      const result = await api('/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      form.elements.password.value = '';
      enterWorkspace(result.user);
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.classList.remove('hidden');
    } finally {
      submit.disabled = false;
      submit.textContent = 'Masuk';
    }
  });
  document.getElementById('logout-button').addEventListener('click', async () => {
    try {
      await api('/logout', { method: 'POST' });
      showLogin();
      document.getElementById('login-form').elements.password.value = '';
      document.getElementById('login-username').focus();
    } catch (error) {
      notify(error.message, 'error');
    }
  });
  document.getElementById('modal-close').addEventListener('click', closeModal);
  modal.addEventListener('click', (event) => {
    if (event.target === modal) closeModal();
  });
  document.getElementById('open-sidebar').addEventListener('click', () => {
    document.getElementById('sidebar').classList.remove('-translate-x-full');
    document.getElementById('sidebar-backdrop').classList.remove('hidden');
  });
  document.getElementById('close-sidebar').addEventListener('click', () => {
    document.getElementById('sidebar').classList.add('-translate-x-full');
    document.getElementById('sidebar-backdrop').classList.add('hidden');
  });
  document.getElementById('sidebar-backdrop').addEventListener('click', () => {
    document.getElementById('sidebar').classList.add('-translate-x-full');
    document.getElementById('sidebar-backdrop').classList.add('hidden');
  });
  (async () => {
    try {
      const result = await api('/me');
      enterWorkspace(result.user);
    } catch (error) {
      showLogin();
      if (error.status !== 401) {
        const errorBox = document.getElementById('login-error');
        errorBox.textContent = `Sesi belum dapat diverifikasi: ${error.message}`;
        errorBox.classList.remove('hidden');
      }
    }
  })();
})();
