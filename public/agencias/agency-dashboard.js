/* ========================================
   VELVET agency DASHBOARD — JS
   ======================================== */

  // Acesso de suporte vindo do admin: #imp=<token>
  let modoSuporte = false;
  if (location.hash.startsWith("#imp=")) {
    localStorage.setItem("token_agency", decodeURIComponent(location.hash.slice(5)));
    history.replaceState(null, "", location.pathname + location.search);
    modoSuporte = true;
  }

  const token = localStorage.getItem("token_agency");

  if (modoSuporte) {
    document.addEventListener("DOMContentLoaded", () => {
      const b = document.createElement("div");
      b.textContent = "Modo suporte — sessão de 1h";
      b.style.cssText = "position:fixed;top:0;left:0;right:0;z-index:9999;background:#f59e0b;color:#000;text-align:center;font:600 13px sans-serif;padding:4px";
      document.body.appendChild(b);
    });
  }

if (!token) {
  window.location.href = "/agencias/login.html";
  throw new Error("Sem token agency");
}

async function authFetch(url, options = {}) {
  return fetch(url, {
    ...options,
    headers: {
      ...(options.headers || {}),
      Authorization: token ? `Bearer ${token}` : ""
    }
  });
}

async function fetchJSON(url) {
  const res = await authFetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function postJSON(url, body) {
  const res = await authFetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.erro || err.error || err.message || `HTTP ${res.status}`);
  }

  return res.json();
}

async function putJSON(url, body) {
  const res = await authFetch(url, {
    method: 'PUT',
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.erro || err.message || `HTTP ${res.status}`);
  }

  return res.json();
}

async function deleteJSON(url) {
  const res = await authFetch(url, { method: 'DELETE' });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json().catch(() => ({}));
}

// ========== HELPERS ==========

function $(id) { return document.getElementById(id); }

function money(v) {
  return Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function fmtDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('pt-BR');
}

function fmtDateTime(d) {
  if (!d) return '—';
  return new Date(d).toLocaleString('pt-BR');
}

function toast(msg, type = '') {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast active ' + type;
  setTimeout(() => t.className = 'toast', 3500);
}

function emptyRow(cols) {
  return `<tr class="empty-row"><td colspan="${cols}">Nenhum registro encontrado</td></tr>`;
}

function badgeStatus(status) {
  const map = {
    pendente: 'badge-warning',
    aprovado: 'badge-success',
    rejeitado: 'badge-danger',
    pago: 'badge-success',
    ativo: 'badge-success',
    normal: 'badge-success',
    em_analise: 'badge-info',
    expirado: 'badge-muted',
    falhou: 'badge-danger',
    iniciado: 'badge-info',
    cancelado: 'badge-danger'
  };
  return `<span class="badge ${map[status] || 'badge-muted'}">${status || '—'}</span>`;
}

function populateMonthSelect(el, startYear = 2025) {
  const now = new Date();
  const months = [];
  for (let y = now.getFullYear(); y >= startYear; y--) {
    const maxM = (y === now.getFullYear()) ? now.getMonth() + 1 : 12;
    for (let m = maxM; m >= 1; m--) {
      const val = `${y}-${String(m).padStart(2, '0')}`;
      const label = new Date(y, m - 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
      months.push({ val, label });
    }
  }
  el.innerHTML = months.map((m, i) =>
    `<option value="${m.val}" ${i === 0 ? 'selected' : ''}>${m.label}</option>`
  ).join('');
}

function buildPagination(containerId, currentPage, totalPages, callback) {
  const container = $(containerId);
  if (!container || totalPages <= 1) {
    if (container) container.innerHTML = '';
    return;
  }
  let html = '';
  const start = Math.max(1, currentPage - 2);
  const end = Math.min(totalPages, currentPage + 2);
  if (currentPage > 1) html += `<button onclick="${callback}(${currentPage - 1})">&laquo;</button>`;
  for (let i = start; i <= end; i++) {
    html += `<button class="${i === currentPage ? 'active' : ''}" onclick="${callback}(${i})">${i}</button>`;
  }
  if (currentPage < totalPages) html += `<button onclick="${callback}(${currentPage + 1})">&raquo;</button>`;
  container.innerHTML = html;
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatDateInput(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

async function carregarAgencia() {
  const res = await fetch("/agency/dashboard/name-agency", {
    headers: {
      Authorization: "Bearer " + localStorage.getItem("token_agency")
    }
  });

  const data = await res.json();

  document.querySelector(".agency-badge").textContent = data.nome;

  if (data.representa_modelos) aplicarModoRepresentante(data);
  if (data.parcerias?.length) mostrarParceria(data.parcerias);
  return data;
}

// Agência que representa as modelos: vê um único ganho (a parte das modelos).
// As demais agências continuam com as telas de sempre.
// Preenchido quando a agência representa as modelos (ex.: AGE): fechamento mostra só o faturamento geral
let _fechRep = null;

// Linhas da distribuição: Modelos, Agência (se tiver %), Velvet e a parceira (se houver)
function linhasDistribuicao(a, pctModelo) {
  const p = v => Number((Number(v || 0) * 100).toFixed(2));
  const pctAg = p(a.percentual_agencia);
  const pctVelvet = p(a.percentual_plataforma);
  const pctParc = p(a.percentual_parceira);
  const linha = (nome, v) => `<tr><td>${nome}</td><td><strong>${v}%</strong></td></tr>`;
  if (pctAg > 0 || (a.percentual_plataforma != null && pctParc > 0)) {
    let h = linha('Modelos', pctModelo);
    if (pctAg > 0) h += linha(escapeHtml(a.nome), pctAg);
    h += linha('Velvet', pctVelvet);
    if (pctParc > 0) h += linha(escapeHtml(a.parceira_nome || 'Parceira'), pctParc);
    return h;
  }
  return linha(`Modelos / ${escapeHtml(a.nome)}`, pctModelo) +
         linha('Velvet e Conecta', Number((100 - pctModelo).toFixed(2)));
}

function aplicarModoRepresentante(agencia) {
  const pct = Number((Number(agencia.percentual_modelo || 0) * 100).toFixed(2));
  _fechRep = { pct, nome: agencia.nome };
  const cabecalho = (tabela, colunas) => {
    $(tabela).querySelector('thead').innerHTML = '<tr>' + colunas.map(c => `<th>${c}</th>`).join('') + '</tr>';
  };
  const emConstrucao = (pagina) => {
    $(pagina).innerHTML = `<div class="card" style="text-align:center;padding:48px 16px">
      <h3>Em construção</h3>
      <p style="color:var(--text-muted)">Esta área ficará disponível em breve.</p>
    </div>`;
  };

  cabecalho('tableTopModelos', ['#', 'Modelo', `Ganhos (${pct}%)`, 'Assinantes']);
  cabecalho('tableRanking', ['Posição', 'Modelo', `Ganhos do Mês (${pct}%)`, 'Última Transação']);
  cabecalho('tableTransacoes', ['Dia da Compra', `Ganhos (${pct}%)`, 'Pendentes', 'Previsto Liberar', 'Liberados']);

  $('page-transacoes').querySelector('.kpi-row').innerHTML = `
    <div class="kpi-card purple"><span>Vendas Totais</span><strong id="tx-total">--</strong></div>
    <div class="kpi-card green"><span>Total Liberado</span><strong id="tx-modelo-lib">--</strong></div>
    <div class="kpi-card orange"><span>Total Pendente</span><strong id="tx-pend-modelo">--</strong><small style="display:block;font-size:0.7em;opacity:0.75">das compras do período</small></div>`;

  $('formPercentuais').closest('.card').innerHTML = `
    <h3>Distribuição de Percentuais</h3>
    <p style="font-size:13px;color:var(--text-muted);margin-bottom:16px;">
      Calculada sobre o valor bruto das vendas.
    </p>
    <table class="table" style="max-width:400px">
      <tbody>${linhasDistribuicao(agencia, pct)}</tbody>
    </table>`;

  // Fechamentos: faturamento geral único (sem divisão agência/modelos; os pagamentos são feitos por fora)
  $('page-fechamento').querySelector('.kpi-row').innerHTML = `
    <div class="kpi-card purple"><span>Faturamento Geral ${escapeHtml(agencia.nome)} (${pct}%)</span><strong id="kpi-fat-geral-modelo">--</strong></div>`;
  cabecalho('tableFechamento', ['Ano', 'Mês', `Faturamento ${escapeHtml(agencia.nome)} (${pct}%)`, 'Data', 'Ações']);

  // Pagamentos: igual às demais agências, mas sem a aba "Modelos" (a gestão das modelos é da própria agência)
  const abaModelos = document.querySelector('#pagamentosTabs [data-tab="pag-modelos"]');
  if (abaModelos) abaModelos.style.display = 'none';
  const conteudoModelos = $('tab-pag-modelos');
  if (conteudoModelos) conteudoModelos.remove();
  const abaTitulo = document.querySelector('#pagamentosTabs [data-tab="pag-agencia"]');
  if (abaTitulo) abaTitulo.closest('.tabs').style.display = 'none';
}

// Menu "Parceria <nome>": só aparece para a agência que é parceira de outra
let _parcerias = [];

function mostrarParceria(parcerias) {
  const titulo = 'Parceria ' + parcerias.map(p => p.nome).join(' / ');
  _parcerias = parcerias;
  $('navParceria').style.display = '';
  $('navParceria').querySelector('span').textContent = titulo;
  pageTitles.parceria = titulo;
  $('par-percentual').textContent = parcerias
    .map(p => `${Number((Number(p.percentual || 0) * 100).toFixed(2))}% das vendas ${p.nome}`)
    .join(' · ');
}

const perfilAgencia = carregarAgencia().catch(err => {
  console.error('Erro ao carregar agência:', err);
  return {};
});

// ========== NAVIGATION ==========

const navItems = document.querySelectorAll('.nav-item');
const pages = document.querySelectorAll('.page');
const pageTitles = {
  overview: 'Visão Geral',
  acessos: 'Acessos por Origem',
  agency: 'Agência',
  fechamento: 'Fechamentos Mensais',
  bancarios: 'Dados Bancários',
  modelos: 'Modelos',
  ranking: 'Ranking',
  transacoes: 'Transações',
  'formularios-chat': 'Formulários Chat',
  'pagamentos-agencia': 'Pagamentos',
  ofertas: 'Ofertas',
  chamados: 'Chamados',
  'chat-agencias': 'Chat Agencias',
  ocorrencias: 'Ocorrências',
  ppv: 'PPV',
  'restricoes-cliente': 'Restrições de Clientes',
  assinaturas: 'Assinaturas',
  feed: 'Feed',
  premium: 'Premium',
  conteudos: 'Conteúdos',
  links: 'Links',
  'avatar-capa': 'Avatar e Capa',
  'bio-perfil': 'Bio e Perfil'
};

const pageLoaders = {};

navItems.forEach(item => {
  item.addEventListener('click', () => {
    const page = item.dataset.page;
    navItems.forEach(n => n.classList.remove('active'));
    item.classList.add('active');
    pages.forEach(p => p.classList.remove('active'));
    const pageEl = $('page-' + page);
    if (pageEl) pageEl.classList.add('active');
    $('pageTitle').textContent = pageTitles[page] || page;
    if (pageLoaders[page]) pageLoaders[page]();
  });
});

// Sidebar toggle
$('sidebarToggle').addEventListener('click', () => {
  $('sidebar').classList.toggle('collapsed');
});

// Mobile sidebar toggle
document.querySelector('.topbar-menu-btn')?.addEventListener('click', () => {
  document.querySelector('.sidebar').classList.toggle('mobile-open');
  document.querySelector('.sidebar-overlay').classList.toggle('active');
});

document.querySelector('.sidebar-overlay')?.addEventListener('click', () => {
  document.querySelector('.sidebar').classList.remove('mobile-open');
  document.querySelector('.sidebar-overlay').classList.remove('active');
});

// Tab handling
document.querySelectorAll('.tabs').forEach(tabGroup => {
  tabGroup.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
      tabGroup.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      const parent = tabGroup.parentElement;
      parent.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
      const target = parent.querySelector('#tab-' + tab.dataset.tab);
      if (target) target.classList.add('active');
    });
  });
});

// ========== MODALS ==========

function openModal(modalId) {
  const modal = document.getElementById(modalId);
  const overlay = document.getElementById('modalOverlay');
  if (modal) modal.classList.add('active');
  if (overlay) overlay.classList.add('active');
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) modal.classList.remove('active');

  const overlay = document.getElementById('modalOverlay');
  const aindaExisteModalAberto = document.querySelector('.modal.active');

  if (overlay && !aindaExisteModalAberto) {
    overlay.classList.remove('active');
  }
}

function closeAllModals() {
  document.querySelectorAll('.modal.active').forEach(m => m.classList.remove('active'));
  const overlay = document.getElementById('modalOverlay');
  if (overlay) overlay.classList.remove('active');
}

function logout() {
  localStorage.removeItem('token_agency');
  window.location.href = '/agencias/login.html';
}

function abrirResetSenha() {
  const el = document.getElementById('novaSenha');
  if (el) el.value = '';
  openModal('modalAgency');
}

// ========== 1. OVERVIEW ==========

let chartFat, chartAcessosOverview;

pageLoaders.overview = async function () {
  try {
    const representa = (await perfilAgencia).representa_modelos;
    const data = await fetchJSON('/agency/dashboard/overview');

    $('kpi-modelos').textContent = Number(data.total_modelos ?? 0);
    $('kpi-vips').textContent = Number(data.vips_ativos ?? 0);
    $('kpi-fatd').textContent = money(Number(data.faturamento_dia ?? 0));
    $('kpi-fatm').textContent = money(Number(data.faturamento_mes ?? 0));

    // Chart faturamento últimos 12 meses
    if (chartFat) {
      chartFat.destroy();
      chartFat = null;
    }

    chartFat = new Chart($('chartOverviewFat'), {
      type: 'bar',
      data: {
        labels: (data.faturamento_12m || []).map(d => d.mes),
        datasets: [{
          label: 'Faturamento',
          data: (data.faturamento_12m || []).map(d => Number(d.total || 0)),
          backgroundColor: 'rgba(123,44,255,0.7)',
          borderRadius: 6
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false }
        },
        scales: {
          y: {
            beginAtZero: true
          }
        }
      }
    });

    // Chart acessos por origem do mês atual
    if (chartAcessosOverview) {
      chartAcessosOverview.destroy();
      chartAcessosOverview = null;
    }

    chartAcessosOverview = new Chart($('chartOverviewAcessos'), {
      type: 'doughnut',
      data: {
        labels: (data.acessos_origem || []).map(d => d.origem),
        datasets: [{
          data: (data.acessos_origem || []).map(d => Number(d.total || 0)),
          backgroundColor: ['#7B2CFF', '#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#EC4899', '#14B8A6']
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: {
            position: 'bottom'
          }
        }
      }
    });

    // Top 5 modelos do mês — lógica Total Modelo Liberado (PIX do mês + Stripe disponivel_em no mês)
    const tbody = $('tableTopModelos').querySelector('tbody');
    tbody.innerHTML = (data.top_modelos || []).map((m, i) => `<tr>
      <td>${i + 1}</td>
      <td>${m.nome || 'Modelo #' + m.modelo_id}</td>
      ${representa ? '' : `<td>${money(m.ganhos_modelo)}</td>`}
      <td>${money(representa ? m.ganhos_modelo : m.ganhos_agencia)}</td>
      <td>${Number(m.assinantes || 0)}</td>
    </tr>`).join('') || emptyRow(representa ? 4 : 5);

  } catch (err) {
    console.error('Erro overview:', err);

    $('kpi-modelos').textContent = '--';
    $('kpi-vips').textContent = '--';
    $('kpi-fatd').textContent = '--';
    $('kpi-fatm').textContent = '--';

    const tbody = $('tableTopModelos')?.querySelector('tbody');
    if (tbody) tbody.innerHTML = emptyRow(5);
  }
};

// ========== 2. ACESSOS ==========

let chartAcessosBar, chartAcessosPie;

pageLoaders.acessos = async function () {
  populateMonthSelect($('acessosMes'));
  await carregarAcessos();
  $('acessosMes').onchange = carregarAcessos;
};

async function carregarFunil() {
  const alvo = $('funilAcessos');
  try {
    renderFunil(alvo, await fetchJSON(`/agency/dashboard/acessos-funil?mes=${$('acessosMes').value}`));
  } catch (err) {
    console.error('Erro no funil:', err);
    alvo.innerHTML = '<div class="card">Não foi possível carregar o funil.</div>';
  }
}

async function carregarAcessos() {
  carregarFunil();
  try {
    const mes = $('acessosMes').value;
    const data = await fetchJSON(`/agency/dashboard/acessos-origem?mes=${mes}`);

    $('kpi-insta').textContent = data.instagram ?? 0;
    $('kpi-tiktok').textContent = data.tiktok ?? 0;
    $('kpi-direto').textContent = data.direto ?? 0;
    $('kpi-totalAcessos').textContent = data.total ?? 0;

    if (data.diario) {
      if (chartAcessosBar) chartAcessosBar.destroy();
      chartAcessosBar = new Chart($('chartAcessosBar'), {
        type: 'bar',
        data: {
          labels: data.diario.map(d => d.dia),
          datasets: [
            { label: 'Instagram', data: data.diario.map(d => d.instagram), backgroundColor: '#7B2CFF', borderRadius: 4 },
            { label: 'TikTok', data: data.diario.map(d => d.tiktok), backgroundColor: '#3B82F6', borderRadius: 4 },
            { label: 'Direto', data: data.diario.map(d => d.direto), backgroundColor: '#10B981', borderRadius: 4 }
          ]
        },
        options: { plugins: { legend: { position: 'top' } }, scales: { x: { stacked: true }, y: { stacked: true, beginAtZero: true } } }
      });
    }

    if (data.distribuicao) {
      if (chartAcessosPie) chartAcessosPie.destroy();
      chartAcessosPie = new Chart($('chartAcessosPie'), {
        type: 'doughnut',
        data: {
          labels: ['Instagram', 'TikTok', 'Direto', 'Outros'],
          datasets: [{
            data: [data.instagram, data.tiktok, data.direto, (data.total - data.instagram - data.tiktok - data.direto)],
            backgroundColor: ['#7B2CFF', '#3B82F6', '#10B981', '#9CA3AF']
          }]
        },
        options: { plugins: { legend: { position: 'bottom' } } }
      });
    }

    const tbody = $('tableAcessosTop').querySelector('tbody');
    tbody.innerHTML = (data.top_modelos || []).map((m, i) => `
      <tr>
        <td>${i + 1}</td>
        <td>${m.nome || 'Modelo #' + m.modelo_id}</td>
        <td>${m.instagram ?? 0}</td>
        <td>${m.tiktok ?? 0}</td>
        <td>${m.direto ?? 0}</td>
        <td><strong>${m.total ?? 0}</strong></td>
      </tr>
    `).join('') || emptyRow(6);

  } catch (err) {
    console.error('Erro acessos:', err);
  }
}

// ========== 3. agency ==========

pageLoaders.agency = async function () {
  try {
    const data = await fetchJSON('/agency/dashboard/agency');
    const tbody = $('tableAgency').querySelector('tbody');
    const agencia = (data || [])[0];

    tbody.innerHTML = agencia ? `
      <tr>
        <td>${agencia.id}</td>
        <td>${escapeHtml(agencia.nome || '—')}</td>
        <td>${agencia.email}</td>
        <td>${fmtDateTime(agencia.created_at)}</td>
        <td>
          <button class="btn btn-sm btn-danger" onclick="abrirResetSenha()">Resetar Senha</button>
        </td>
      </tr>
    ` : emptyRow(5);

    if (agencia) {
      _pctParceira = Number((Number((await perfilAgencia).percentual_parceira || 0) * 100).toFixed(2));
      const inpVelvet = $('inputPercentualVelvet');
      const inpAg = $('inputPercentualAgencia');
      const inpMod = $('inputPercentualModelo');
      if (inpVelvet) inpVelvet.value = (agencia.percentual_plataforma * 100).toFixed(2);
      if (inpAg) inpAg.value = (agencia.percentual_agencia * 100).toFixed(2);
      if (inpMod) inpMod.value = (agencia.percentual_modelo * 100).toFixed(2);
      atualizarSoma();
    }
  } catch (err) {
    console.error('Erro agency:', err);
  }
};

let _pctParceira = 0; // % da agência parceira, definido pela Velvet

function atualizarSoma() {
  const ag     = Number($('inputPercentualAgencia')?.value || 0);
  const mod    = Number($('inputPercentualModelo')?.value || 0);
  const velvet = Number($('inputPercentualVelvet')?.value || 0);

  const maxDisponivel = Number((100 - velvet - _pctParceira).toFixed(2));
  const total = velvet + _pctParceira + ag + mod;

  const info = $('percentualSomaInfo');
  if (!info) return;

  if (ag + mod > maxDisponivel) {
    info.style.color = 'var(--red)';
    info.textContent = `❌ Excede limite: ${total.toFixed(2)}% (máx: 100%)`;
  } else if (ag + mod === maxDisponivel) {
    info.style.color = 'var(--green)';
    info.textContent = `✔ Perfeito: ${total.toFixed(2)}%`;
  } else {
    info.style.color = 'var(--text-muted)';
    info.textContent = `Total: ${total.toFixed(2)}% (Velvet ${velvet}%${_pctParceira > 0 ? ` + Parceira ${_pctParceira}%` : ''} + Agência ${ag}% + Modelo ${mod}%)`;
  }
}

async function salvarPercentuais(e) {
  e.preventDefault();

  const ag     = Number($('inputPercentualAgencia').value);
  const mod    = Number($('inputPercentualModelo').value);
  const velvet = Number($('inputPercentualVelvet')?.value || 0);

  if (Number((ag + mod + velvet + _pctParceira).toFixed(2)) > 100) {
    toast(
      `Soma inválida: Velvet ${velvet}%${_pctParceira > 0 ? ` + Parceira ${_pctParceira}%` : ''} + Agência ${ag}% + Modelo ${mod}% = ${velvet + _pctParceira + ag + mod}%`,
      'error'
    );
    return;
  }

  try {
    await putJSON('/agency/dashboard/agency/percentuais', {
      percentual_agencia: ag,
      percentual_modelo: mod
    });

    toast('Percentuais atualizados com sucesso!', 'success');
  } catch (err) {
    toast('Erro: ' + err.message, 'error');
  }
}

async function resetSenha() {
  const senha = document.getElementById('novaSenha').value;

  if (!senha || senha.length < 6) {
    toast('Senha inválida (mínimo 6 caracteres)', 'error');
    return;
  }

  try {
    await putJSON('/agency/dashboard/agency/reset-password', { senha });
    toast('Senha atualizada com sucesso', 'success');
    closeModal('modalAgency');
  } catch (err) {
    console.error('Erro reset senha:', err);
    toast('Erro ao atualizar senha', 'error');
  }
}


// ========== 7. FECHAMENTO ==========

let fechamentosAgencyCache = [];

// Cards e tabela dos ganhos como parceira (vazio para quem não tem parceria no mês)
function cardsParceriaFechamento(f, card) {
  if (!(Number(f.total_parceria) > 0) && !_parcerias.length) return '';
  const proprio = Number(_fechRep ? f.total_modelo : f.total_agencia) || 0;
  return card('Faturado como Parceira', f.total_parceria) +
         card('Total da Agência (com parceria)', proprio + Number(f.total_parceria || 0));
}

function tabelaParceriaFechamento(f) {
  const linhas = f.parceria_detalhe || [];
  if (!linhas.length) return '';
  return `
    <h3 style="margin:24px 0 8px">Ganhos como Parceira</h3>
    <table class="table">
      <thead><tr><th>Agência</th><th>Vendas da agência</th><th>Ganho da parceria</th></tr></thead>
      <tbody>${linhas.map(d => `
        <tr><td>${escapeHtml(d.nome)}</td><td>${money(d.vendas)}</td><td>${money(d.ganho)}</td></tr>`).join('')}
      </tbody>
    </table>`;
}

// Coluna "Parceira" e card do total geral, só para agências que são parceiras de outra
function prepararColunaParceria(mostrar, totalGeral) {
  const cab = $('tableFechamento').querySelector('thead tr');
  let th = $('thFechParceria');
  if (mostrar && !th) {
    th = document.createElement('th');
    th.id = 'thFechParceria';
    th.textContent = 'Parceira';
    cab.insertBefore(th, cab.children[_fechRep ? 3 : 4]);
  }
  if (th) th.style.display = mostrar ? '' : 'none';

  let kpi = $('kpi-fat-geral-parceria');
  if (mostrar && !kpi) {
    $('page-fechamento').querySelector('.kpi-row').insertAdjacentHTML('beforeend',
      '<div class="kpi-card orange"><span>Faturamento Geral como Parceira</span><strong id="kpi-fat-geral-parceria">--</strong></div>');
    kpi = $('kpi-fat-geral-parceria');
  }
  if (kpi) kpi.textContent = money(totalGeral);
}

pageLoaders.fechamento = async function () {
  await perfilAgencia;
  try {
    const data = await fetchJSON('/agency/dashboard/fechamentos-agency');
    fechamentosAgencyCache = data.rows || [];

    $('kpi-fat-geral-modelo').textContent = money(data.totais_gerais?.faturamento_modelo);
    if (!_fechRep) $('kpi-fat-geral-agencia').textContent = money(data.totais_gerais?.faturamento_agencia);

    const totalParceria = Number(data.totais_gerais?.faturamento_parceria) || 0;
    const ehParceira = _parcerias.length > 0 || totalParceria > 0;
    prepararColunaParceria(ehParceira, totalParceria);
    const tdParceria = r => ehParceira ? `<td>${money(r.total_parceria)}</td>` : '';

    const tbody = $('tableFechamento').querySelector('tbody');
    if (_fechRep) {
      tbody.innerHTML = fechamentosAgencyCache.map(r => `
        <tr>
          <td>${r.ano}</td>
          <td>${r.mes}</td>
          <td>${money(r.total_modelo)}</td>
          ${tdParceria(r)}
          <td>${fmtDateTime(r.created_at)}</td>
          <td><button class="btn btn-primary" onclick="abrirDetalheFechamentoAgency(${r.id})">Ver detalhe</button></td>
        </tr>
      `).join('') || emptyRow(ehParceira ? 6 : 5);
      return;
    }
    tbody.innerHTML = fechamentosAgencyCache.map(r => `
      <tr>
        <td>${r.ano}</td>
        <td>${r.mes}</td>
        <td>${money(r.total_bruto)}</td>
        <td>${money(r.total_agencia)}</td>
        ${tdParceria(r)}
        <td>${money(r.total_modelo)}</td>
        <td>${money(r.total_bruto_midia)}</td>
        <td>${money(r.total_bruto_assinatura)}</td>
        <td>${fmtDateTime(r.created_at)}</td>
        <td><button class="btn btn-primary" onclick="abrirDetalheFechamentoAgency(${r.id})">Ver detalhe</button></td>
      </tr>
    `).join('') || emptyRow(ehParceira ? 10 : 9);
  } catch (err) {
    console.error('Erro fechamento:', err);
    toast('Erro ao carregar fechamentos', 'error');
  }
};

async function gerarFechamentoAgency() {
  const mesInput = $('novoFechamentoMes').value;
  if (!mesInput) return toast('Selecione o mês', 'error');
  const [ano, mes] = mesInput.split('-').map(Number);

  try {
    await postJSON('/agency/dashboard/fechamentos-agency', { ano, mes });
    toast('Fechamento gerado!', 'success');
    pageLoaders.fechamento();
  } catch (err) {
    toast('Erro: ' + (err.message || 'Não foi possível gerar o fechamento'), 'error');
  }
}

let fechamentoDetalheAtual = null;

async function abrirDetalheFechamentoAgency(id) {
  try {
    const f = await fetchJSON(`/agency/dashboard/fechamentos-agency/${id}`);
    fechamentoDetalheAtual = f;

    const meses = ['', 'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
    $('fechDetalheTitulo').textContent = `Fechamento — ${meses[f.mes]}/${f.ano}`;

    const rep = _fechRep;
    const kpis = rep
      ? `<div class="kpi-card purple"><span>Faturamento ${escapeHtml(rep.nome)} (${rep.pct}%)</span><strong>${money(f.total_modelo)}</strong></div>`
      : `<div class="kpi-card purple"><span>Faturado Agência</span><strong>${money(f.total_agencia)}</strong></div>
         <div class="kpi-card green"><span>Faturado Modelos</span><strong>${money(f.total_modelo)}</strong></div>`;
    const sufixo = rep ? ` (${rep.pct}%)` : '';

    const kpisParceria = cardsParceriaFechamento(f, (titulo, valor) =>
      `<div class="kpi-card orange"><span>${titulo}</span><strong>${money(valor)}</strong></div>`);

    $('fechDetalheCorpo').innerHTML = `
      <div class="kpi-row">${kpis}${kpisParceria}</div>
      <table class="table">
        <thead><tr><th>Modelo</th><th>Mídias${sufixo}</th><th>Assinaturas${sufixo}</th><th>Total</th></tr></thead>
        <tbody>
          ${(f.modelos || []).map(m => `
            <tr>
              <td>${escapeHtml(m.nome_exibicao || m.nome || ('Modelo #' + m.modelo_id))}</td>
              <td>${money(m.total_midias)}</td>
              <td>${money(m.total_assinaturas)}</td>
              <td>${money(m.total_geral)}</td>
            </tr>
          `).join('') || emptyRow(4)}
        </tbody>
      </table>
      ${tabelaParceriaFechamento(f)}
    `;

    openModal('modalFechamentoDetalhe');
  } catch (err) {
    toast('Erro ao abrir detalhe: ' + err.message, 'error');
  }
}

async function recalcularFechamentoAgency() {
  const f = fechamentoDetalheAtual;
  if (!f) return;
  const btn = $('btnRecalcularFechamento');
  btn.disabled = true;
  btn.textContent = 'Recalculando...';
  try {
    await postJSON(`/agency/dashboard/fechamentos-agency/${f.id}/recalcular`, {});
    toast('Fechamento recalculado!', 'success');
    await abrirDetalheFechamentoAgency(f.id);
    pageLoaders.fechamento();
  } catch (err) {
    toast('Erro ao recalcular: ' + err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = '↺ Recalcular';
  }
}

function imprimirFechamentoAgency() {
  const f = fechamentoDetalheAtual;
  if (!f) return;

  const meses = ['', 'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
  const win = window.open('', '_blank');
  win.document.write(`<!DOCTYPE html><html lang="pt-BR"><head>
    <meta charset="UTF-8">
    <title>Fechamento — ${meses[f.mes]}/${f.ano}</title>
    <style>
      * { margin:0; padding:0; box-sizing:border-box; }
      body { font-family: Arial, sans-serif; font-size:13px; color:#111; padding:40px; }
      h1 { font-size:20px; margin-bottom:4px; }
      .sub { color:#666; font-size:12px; margin-bottom:32px; }
      table { width:100%; border-collapse:collapse; margin-top:16px; }
      td, th { padding:6px 8px; border-bottom:1px solid #e5e7eb; }
      th { background:#f3f4f6; font-weight:600; font-size:12px; text-align:left; }
      .resumo { display:grid; grid-template-columns:repeat(2,1fr); gap:16px; margin:24px 0; }
      .card { border:1px solid #e5e7eb; border-radius:8px; padding:16px; }
      .card-label { font-size:11px; color:#666; text-transform:uppercase; margin-bottom:4px; }
      .card-value { font-size:20px; font-weight:700; }
      .green { color:#16a34a; } .red { color:#dc2626; } .purple { color:#6366f1; }
      @media print { body { padding:20px; } }
    </style>
  </head><body>
    <h1>Velvet Agências — Fechamento Mensal</h1>
    <div class="sub">${meses[f.mes]} de ${f.ano} &nbsp;·&nbsp; Gerado em ${new Date().toLocaleDateString('pt-BR')}</div>

    <div class="resumo">
      ${_fechRep
        ? `<div class="card"><div class="card-label">Faturamento ${escapeHtml(_fechRep.nome)} (${_fechRep.pct}%)</div><div class="card-value purple">${money(f.total_modelo)}</div></div>`
        : `<div class="card"><div class="card-label">Faturado Agência</div><div class="card-value purple">${money(f.total_agencia)}</div></div>
      <div class="card"><div class="card-label">Faturado Modelos</div><div class="card-value green">${money(f.total_modelo)}</div></div>`}
      ${cardsParceriaFechamento(f, (titulo, valor) =>
        `<div class="card"><div class="card-label">${titulo}</div><div class="card-value purple">${money(valor)}</div></div>`)}
    </div>

    <h2>Detalhamento por Modelo</h2>
    <table>
      <thead><tr><th>Modelo</th><th>Mídias${_fechRep ? ` (${_fechRep.pct}%)` : ''}</th><th>Assinaturas${_fechRep ? ` (${_fechRep.pct}%)` : ''}</th><th>Total</th></tr></thead>
      <tbody>
        ${(f.modelos || []).map(m => `
          <tr>
            <td>${m.nome_exibicao || m.nome || ('Modelo #' + m.modelo_id)}</td>
            <td>${money(m.total_midias)}</td>
            <td>${money(m.total_assinaturas)}</td>
            <td>${money(m.total_geral)}</td>
          </tr>
        `).join('')}
      </tbody>
    </table>
    ${tabelaParceriaFechamento(f)}
  </body></html>`);
  win.document.close();
  win.focus();
  setTimeout(() => win.print(), 300);
}

// ========== 8. DADOS BANCÁRIOS ==========

pageLoaders.bancarios = function () {
  carregarBancarios(1);
  $('bancariosFiltro').onchange = () => carregarBancarios(1);
};

async function carregarBancarios(page) {
  try {
    const status = $('bancariosFiltro').value;
    const data = await fetchJSON(`/agency/dashboard/dados-bancarios?page=${page}&limit=20&status=${status}`);
    const tbody = $('tableBancarios').querySelector('tbody');
    tbody.innerHTML = (data.rows || []).map(r => `
      <tr>
        <td>${r.modelo_id}</td>
        <td>${r.modelo_nome || 'Modelo #' + r.modelo_id}</td>
        <td>${r.tipo}</td>
        <td>${r.pix_chave || '—'}</td>
        <td>${r.titular_nome}</td>
        <td>${badgeStatus(r.status)}</td>
        <td>
          <button class="btn btn-sm btn-primary" onclick="editarBancario(${r.id})">Editar</button>
          ${r.status === 'pendente' ? `
            <button class="btn btn-sm btn-success" onclick="aprovarBancario(${r.id})">Aprovar</button>
            <button class="btn btn-sm btn-danger" onclick="rejeitarBancario(${r.id})">Rejeitar</button>
          ` : ''}
        </td>
      </tr>
    `).join('') || emptyRow(7);
    buildPagination('paginationBancarios', page, data.totalPages || 1, 'carregarBancarios');
  } catch (err) { console.error('Erro bancários:', err); }
}

async function abrirModalNovoDadoBancario() {
  try {
    const modelos = await fetchJSON('/agency/dashboard/modelos-lista');
    const select = $('novoBancarioModeloId');
    select.innerHTML = modelos.map(m => `<option value="${m.id}">${escapeHtml(m.nome)}</option>`).join('');
    $('formNovoDadoBancario').reset();
    openModal('modalNovoDadoBancario');
  } catch (err) {
    toast('Erro ao carregar modelos: ' + err.message, 'error');
  }
}

async function salvarNovoDadoBancario(e) {
  e.preventDefault();
  const form = new FormData(e.target);

  try {
    await postJSON('/agency/dashboard/dados-bancarios', {
      modelo_id: Number(form.get('modelo_id')),
      tipo: form.get('tipo'),
      pix_tipo: form.get('pix_tipo'),
      pix_chave: form.get('pix_chave'),
      banco: form.get('banco'),
      agencia: form.get('agencia'),
      conta: form.get('conta'),
      conta_tipo: form.get('conta_tipo'),
      titular_nome: form.get('titular_nome'),
      titular_documento: form.get('titular_documento'),
      confirmado_titular: form.get('confirmado_titular') === 'on'
    });
    toast('Dados bancários cadastrados!', 'success');
    closeModal('modalNovoDadoBancario');
    carregarBancarios(1);
  } catch (err) {
    toast('Erro ao salvar: ' + err.message, 'error');
  }
}

async function aprovarBancario(id) {
  try {
    await putJSON('/agency/dashboard/dados-bancarios/' + id, { status: 'aprovado' });
    toast('Dados bancários aprovados!', 'success');
    carregarBancarios(1);
  } catch (err) { toast('Erro: ' + err.message, 'error'); }
}

async function rejeitarBancario(id) {
  const motivo = prompt('Motivo da rejeição:');
  if (!motivo) return;
  try {
    await putJSON('/agency/dashboard/dados-bancarios/' + id, { status: 'rejeitado', motivo_rejeicao: motivo });
    toast('Dados bancários rejeitados', 'success');
    carregarBancarios(1);
  } catch (err) { toast('Erro: ' + err.message, 'error'); }
}

async function editarBancario(id) {
  try {
    const data = await fetchJSON('/agency/dashboard/dados-bancarios/' + id);
    openEditModal('Editar Dados Bancários', '/agency/dashboard/dados-bancarios/' + id, 'PUT', [
      { name: 'tipo', label: 'Tipo', value: data.tipo },
      { name: 'pix_tipo', label: 'Tipo PIX', value: data.pix_tipo },
      { name: 'pix_chave', label: 'Chave PIX', value: data.pix_chave },
      { name: 'banco', label: 'Banco', value: data.banco },
      { name: 'agencia', label: 'Agência', value: data.agencia },
      { name: 'conta', label: 'Conta', value: data.conta },
      { name: 'titular_nome', label: 'Titular Nome', value: data.titular_nome },
      { name: 'titular_documento', label: 'Titular Documento', value: data.titular_documento },
      { name: 'status', label: 'Status', type: 'select', value: data.status, options: ['pendente', 'aprovado', 'rejeitado'] }
    ], () => carregarBancarios(1));
  } catch (err) { toast('Erro: ' + err.message, 'error'); }
}

// ========== 9. MODELOS ==========

let modelosSearchTimeout;

pageLoaders.modelos = function () {
  carregarModelos(1);
  carregarConvite();
  $('modelosBusca').oninput = () => {
    clearTimeout(modelosSearchTimeout);
    modelosSearchTimeout = setTimeout(() => carregarModelos(1), 400);
  };
};

async function carregarModelos(page) {
  try {
    const busca = $('modelosBusca').value;
    const data = await fetchJSON(`/agency/dashboard/modelos?page=${page}&limit=20&busca=${encodeURIComponent(busca)}`);
    const tbody = $('tableModelos').querySelector('tbody');
    tbody.innerHTML = (data.rows || []).map(r => `
      <tr>
        <td>${r.id}</td>
        <td>${r.nome_exibicao || r.nome}</td>
        <td>${r.email || '—'}</td>
        <td>${r.verificada ? '<span class="badge badge-success">Sim</span>' : '<span class="badge badge-muted">Não</span>'}</td>
        <td>${r.feed ? '<span class="badge badge-success">Sim</span>' : '<span class="badge badge-muted">Não</span>'}</td>
        <td>${r.agencia_nome || '—'}</td>
        <td>
          <button class="btn btn-sm btn-primary" onclick="editarModelo(${r.id})">Editar</button>
          <button class="btn btn-sm btn-ghost" onclick="verDadosModelo(${r.id})">Dados</button>
        </td>
      </tr>
    `).join('') || emptyRow(7);
    buildPagination('paginationModelos', page, data.totalPages || 1, 'carregarModelos');
  } catch (err) { console.error('Erro modelos:', err); }
}

async function editarModelo(id) {
  try {
    const [data, dadosExtra] = await Promise.all([
      fetchJSON('/agency/dashboard/modelos/' + id),
      fetchJSON('/agency/dashboard/modelos-dados/' + id).catch(() => ({}))
    ]);

    openEditModal('Editar Modelo #' + id, '/agency/dashboard/modelos/' + id, 'PUT', [
      { name: 'nome', label: 'Nome', value: data.nome || '' },
      { name: 'nome_exibicao', label: 'Nome Exibição', value: data.nome_exibicao || '' },
      { name: 'bio', label: 'Bio', type: 'textarea', value: data.bio || '' },
      { name: 'local', label: 'Local', value: data.local || '' },
      { name: 'genero', label: 'Gênero', type: 'select', value: data.genero || '', options: [
          { value: '', label: 'Selecione...' },
          { value: 'mulher', label: 'Mulher' },
          { value: 'homem', label: 'Homem' },
          { value: 'nao_binario', label: 'Não binário' }
        ]
      },
      { name: 'classificacao_conteudo', label: 'Tipo de Conteúdo', type: 'select', value: dadosExtra.classificacao_conteudo || '', options: [
          { value: '', label: 'Não definido' },
          { value: 'social', label: '🌍 Social' },
          { value: 'premium', label: '🔥 Premium' },
          { value: 'adulto', label: '🔒 Privado' }
        ]
      },
      { name: 'created_at_view', label: 'Criado em', value: fmtDateTime(data.created_at), disabled: true},
      { name: 'ativo', label: 'Ativo', type: 'checkbox', value: !!data.ativo }
    ], () => carregarModelos(1));
  } catch (err) {
    toast('Erro: ' + err.message, 'error');
  }
}

async function verDadosModelo(id) {
  try {
    const data = await fetchJSON('/agency/dashboard/modelos-dados/' + id);
    openEditModal('Dados do Modelo #' + id, '/agency/dashboard/modelos-dados/' + id, 'PUT', [
      { name: 'nome_completo', label: 'Nome Completo', value: data.nome_completo },
      { name: 'data_nascimento', label: 'Nascimento', type: 'date', value: data.data_nascimento },
      { name: 'telefone', label: 'Telefone', value: data.telefone },
      { name: 'endereco', label: 'Endereço', value: data.endereco },
      { name: 'pais', label: 'País', value: data.pais },
      { name: 'estado', label: 'Estado', value: data.estado },
      { name: 'cidade', label: 'Cidade', value: data.cidade },
      { name: 'instagram', label: 'Instagram', value: data.instagram },
      { name: 'tiktok', label: 'TikTok', value: data.tiktok }
    ], () => carregarModelos(1));
  } catch (err) { toast('Erro: ' + err.message, 'error'); }
}

// ========== 10. RANKING ==========

let chartRanking;

pageLoaders.ranking = async function () {
  populateMonthSelect($('rankingMes'));
  await carregarRanking();

  $('rankingMes').onchange = carregarRanking;
};

async function carregarRanking() {
  try {
    const mes = $('rankingMes')?.value || '';
    const url = mes
      ? `/agency/dashboard/ranking?mes=${encodeURIComponent(mes)}`
      : '/agency/dashboard/ranking';

    const representa = (await perfilAgencia).representa_modelos;
    const data = await fetchJSON(url);

    const tbody = $('tableRanking').querySelector('tbody');
    tbody.innerHTML = (data || []).map((r, i) => `
      <tr>
        <td><strong>${i + 1}</strong></td>
        <td>${r.nome || 'Modelo #' + r.modelo_id}</td>
        ${representa ? '' : `<td>${money(r.ganhos_total)}</td>`}
        <td>${money(representa ? r.ganhos_total : r.ganhos_agencia)}</td>
        <td>${fmtDateTime(r.atualizado_em)}</td>
      </tr>
    `).join('') || emptyRow(representa ? 4 : 5);

    const top10 = (data || []).slice(0, 10);

    if (chartRanking) chartRanking.destroy();

    chartRanking = new Chart($('chartRanking'), {
      type: 'bar',
      data: {
        labels: top10.map(r => r.nome || '#' + r.modelo_id),
        datasets: [{
          label: 'Ganhos do mês',
          data: top10.map(r => Number(r.ganhos_total || 0)),
          backgroundColor: 'rgba(123,44,255,0.7)',
          borderRadius: 6
        }]
      },
      options: {
        indexAxis: 'y',
        plugins: { legend: { display: false } },
        scales: {
          x: { beginAtZero: true }
        }
      }
    });
  } catch (err) {
    console.error('Erro ranking:', err);
  }
}

// ========== 15. PAGAMENTOS ==========

pageLoaders['pagamentos-agencia'] = async function () {
  await carregarPagamentosAgenciaRecebidos();
  if ((await perfilAgencia).representa_modelos) return; // sem aba Modelos
  await carregarPagamentosModelosRecebidos();
};

async function carregarPagamentosAgenciaRecebidos() {
  try {
    const rows = await fetchJSON('/agency/dashboard/pagamentos-recebidos');
    const tbody = $('tablePagAgencia').querySelector('tbody');
    tbody.innerHTML = (rows || []).map(r => `
      <tr>
        <td>${money(r.valor)}</td>
        <td>${String(r.mes).padStart(2, '0')}/${r.ano}</td>
        <td>${fmtDate(r.data)}</td>
        <td>${escapeHtml(r.descricao || '—')}</td>
      </tr>
    `).join('') || emptyRow(4);
  } catch (err) {
    console.error('Erro pagamentos recebidos agência:', err);
  }
}

async function carregarPagamentosModelosRecebidos() {
  try {
    const rows = await fetchJSON('/agency/dashboard/pagamentos-modelos-recebidos');
    const tbody = $('tablePagModelos').querySelector('tbody');
    tbody.innerHTML = (rows || []).map(r => `
      <tr>
        <td>${escapeHtml(r.nome_exibicao || r.nome || ('Modelo #' + r.modelo_id))}</td>
        <td>${fmtDate(r.mes)}</td>
        <td>${money(r.total_midias)}</td>
        <td>${money(r.total_assinaturas)}</td>
        <td>${money(r.total_geral)}</td>
        <td>${badgeStatus(r.status)}</td>
        <td>${fmtDateTime(r.pago_em)}</td>
        <td>
          ${r.recibo_pdf_signed_url
            ? `<a href="${r.recibo_pdf_signed_url}" target="_blank" class="btn btn-sm btn-ghost">Abrir Recibo</a>`
            : `<span class="badge badge-muted">Sem recibo</span>`}
        </td>
      </tr>
    `).join('') || emptyRow(8);
  } catch (err) {
    console.error('Erro pagamentos recebidos modelos:', err);
  }
}

// ========== GENERIC EDIT MODAL ==========

let editCallback = null;
let editUrl = '';
let editMethod = 'PUT';

function openEditModal(title, url, method, fields, callback) {
  editUrl = url;
  editMethod = method;
  editCallback = callback;

  $('modalEditTitle').textContent = title;
  const container = $('modalEditFields');

  function escapeHtml(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  function formatDate(v) {
    if (!v) return '';
    try {
      return new Date(v).toISOString().split('T')[0];
    } catch {
      return '';
    }
  }

  container.innerHTML = fields.map(f => {
    const disabled = f.disabled ? 'disabled' : '';
    const required = f.required ? 'required' : '';

    // ✔️ CHECKBOX
    if (f.type === 'checkbox') {
      return `<label class="checkbox-label">
        <input type="checkbox" name="${f.name}" ${f.value ? 'checked' : ''} ${disabled}>
        ${f.label}
      </label>`;
    }

    // ✔️ TEXTAREA
    if (f.type === 'textarea') {
      return `<label>${f.label}
        <textarea name="${f.name}" ${disabled} ${required}>${escapeHtml(f.value)}</textarea>
      </label>`;
    }

    // ✔️ SELECT
    if (f.type === 'select') {
      return `<label>${f.label}
        <select name="${f.name}" ${disabled} ${required}>
          ${(f.options || []).map(o => {
            const val = typeof o === 'object' ? o.value : o;
            const label = typeof o === 'object' ? o.label : o;
            return `<option value="${escapeHtml(val)}"
              ${String(val) === String(f.value ?? '') ? 'selected' : ''}>
              ${escapeHtml(label)}
            </option>`;
          }).join('')}
        </select>
      </label>`;
    }

    // ✔️ DATE FIX (CRÍTICO)
    let value = f.value ?? '';
    if (f.type === 'date') {
      value = formatDate(value);
    }

    // ✔️ NUMBER STEP DINÂMICO
    let step = '';
    if (f.type === 'number') {
      step = f.step ? `step="${f.step}"` : 'step="any"';
    }

    return `<label>${f.label}
      <input
        type="${f.type || 'text'}"
        name="${f.name}"
        value="${escapeHtml(value)}"
        ${step}
        ${disabled}
        ${required}
      >
    </label>`;
  }).join('');

  openModal('modalEdit');
}

async function salvarEdicao(e) {
  e.preventDefault();
  const form = new FormData(e.target);
  const body = {};

  const container = $('modalEditFields');
  container.querySelectorAll('input, textarea, select').forEach(el => {
    if (el.type === 'checkbox') {
      body[el.name] = el.checked;
    } else if (el.type === 'number') {
      body[el.name] = el.value ? Number(el.value) : null;
    } else {
      body[el.name] = el.value || null;
    }
  });

  console.log('body enviado:', body);

  try {
    if (editMethod === 'PUT') {
      await putJSON(editUrl, body);
    } else {
      await postJSON(editUrl, body);
    }
    toast('Salvo com sucesso!', 'success');
    closeAllModals();
    if (editCallback) editCallback();
  } catch (err) {
    toast('Erro: ' + err.message, 'error');
  }
}

// ========== 16. GESTÃO DE MODELOS (Ofertas, Assinaturas, Feed, Premium, Conteúdos, Links, Avatar/Capa, Bio/Perfil) ==========

async function popularSelectModeloSeVazio(selectId) {
  const select = $(selectId);
  if (!select.options.length) {
    const modelos = await fetchJSON('/agency/dashboard/modelos-lista');
    select.innerHTML = modelos.map(m => `<option value="${m.id}">${escapeHtml(m.nome)}</option>`).join('');
  }
  return Number(select.value) || null;
}

// ========== TRANSAÇÕES ==========

let _txPage = 1;
let _txMetodo = '';

function setTxMetodo(m) {
  _txMetodo = m;
  _txPage = 1;
  document.querySelectorAll('#txMetodoTabs button').forEach(b => {
    b.className = 'btn ' + (b.dataset.metodo === m ? 'btn-primary' : 'btn-ghost');
  });
  carregarTransacoes();
}
let _txTotalPages = 1;

pageLoaders.transacoes = async function () {
  populateMonthSelect($('transacoesMes'));
  // Popula modelos mantendo a opção "Todas as modelos"
  const selMod = $('transacoesModelo');
  if (selMod.options.length <= 1) {
    try {
      const modelos = await fetchJSON('/agency/dashboard/modelos-lista');
      selMod.innerHTML = `<option value="">Todas as modelos</option>` +
        modelos.map(m => `<option value="${m.id}">${escapeHtml(m.nome)}</option>`).join('');
    } catch (_) {}
  }
  await carregarTransacoes();
  $('transacoesMes').onchange = () => { _txPage = 1; carregarTransacoes(); };
  $('transacoesModelo').onchange = () => { _txPage = 1; carregarTransacoes(); };
};

async function carregarTransacoes() {
  const mes      = $('transacoesMes')?.value || '';
  const modeloId = $('transacoesModelo')?.value || '';
  const params   = new URLSearchParams({ page: _txPage });
  if (mes)      params.set('mes', mes);
  if (modeloId) params.set('modelo_id', modeloId);
  if (_txMetodo) params.set('metodo', _txMetodo);

  const money = v => 'R$ ' + Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  try {
    const perfil = await perfilAgencia;
    const representa = perfil.representa_modelos;
    const data = await fetchJSON(`/agency/dashboard/transacoes?${params}`);
    const t = data.totais || {};

    $('tx-modelo-lib').textContent   = money(t.liberado_modelo);
    if (representa) {
      $('tx-pend-modelo').textContent = money(t.pendente_compras);
      $('tx-total').textContent       = money(t.modelo_compras);
    } else {
      $('tx-agencia-lib').textContent  = money(t.liberado_agencia);
      $('tx-pend-modelo').textContent  = money(t.pendente_modelo);
      $('tx-pend-agencia').textContent = money(t.pendente_agencia);
    }

    const hintLibM = $('tx-lib-modelo-hint'), hintLibA = $('tx-lib-agencia-hint');
    const txtLib = mes ? 'liberado neste mês (inclui compras de meses anteriores)' : '';
    if (hintLibM) hintLibM.textContent = txtLib;
    if (hintLibA) hintLibA.textContent = txtLib;
    const hintMod  = $('tx-pend-modelo-hint');
    const hintAgen = $('tx-pend-agencia-hint');
    if (hintMod)  hintMod.textContent  = mes ? 'c/ previsão p/ liberar neste mês' : 'stripe pendente (acumulado)';
    if (hintAgen) hintAgen.textContent = mes ? 'c/ previsão p/ liberar neste mês' : 'stripe pendente (acumulado)';

    const fmtDia = d => { const s = String(d||'').substring(0,10); const [y,mo,dd]=s.split('-'); return dd&&mo&&y?`${dd}/${mo}/${y}`:''; };
    const fmtHora = d => new Date(d).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
    const fmtDiaSP = d => new Date(d).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
    // data de liberação: mesma referência (dia UTC) usada nos cards e no painel da modelo
    const fmtDiaLib = d => new Date(d).toLocaleDateString('pt-BR', { timeZone: 'UTC' });

    // Lista transação a transação (como no painel da modelo)
    const lp = new URLSearchParams({ page: _txPage });
    if (mes)      lp.set('mes', mes);
    if (modeloId) lp.set('modelo_id', modeloId);
    if (_txMetodo) lp.set('metodo', _txMetodo);
    const lista = await fetchJSON(`/agency/dashboard/transacoes-lista?${lp}`);

    const tipoBadge = tipo => {
      const cores = { assinatura: ['#e0f7fa', '#0e7490'], midia: ['#f3e8ff', '#7e22ce'] };
      const [bg, fg] = cores[tipo] || ['#f1f5f9', '#475569'];
      return `<span style="background:${bg};color:${fg};padding:2px 10px;border-radius:999px;font-size:12px;font-weight:600">${escapeHtml(tipo || '—')}</span>`;
    };
    const gwBadge = gw => gw === 'stripe'
      ? '<span style="background:#ede9fe;color:#6d28d9;padding:2px 10px;border-radius:999px;font-size:12px;font-weight:600">Cartão</span>'
      : '<span style="background:#e0f2fe;color:#0369a1;padding:2px 10px;border-radius:999px;font-size:12px;font-weight:600">PIX</span>';
    const statusCell = r => {
      if (r.status === 'chargeback')
        return '<span style="color:#dc2626;font-weight:600">✕ Chargeback</span>';
      const lib = r.gateway !== 'stripe' || (r.disponivel_em && new Date(r.disponivel_em) <= new Date());
      if (lib) {
        return r.gateway === 'stripe'
          ? `<span style="color:#16a34a;font-weight:600">✓ Liberado em ${fmtDiaLib(r.disponivel_em)}</span>`
          : '<span style="color:#16a34a;font-weight:600">✓ Liberado</span>';
      }
      const dt = r.disponivel_em ? fmtDiaLib(r.disponivel_em) : (() => {
        const d = new Date(r.created_at); d.setUTCDate(d.getUTCDate() + 30); return fmtDiaSP(d) + ' (estimada)';
      })();
      return `<span style="color:#f59e0b;font-weight:600">◷ Libera ${dt}</span>`;
    };

    // Agência com parceira: mostra a parte da agência e a da parceira em cada venda
    const temParceira = Number(perfil.percentual_parceira) > 0 ||
      (lista.rows || []).some(r => Number(r.parceira_fee) > 0);
    const mostraAgencia = !representa || temParceira;
    const numColunas = 7 + (mostraAgencia ? 1 : 0) + (temParceira ? 2 : 0);

    $('tableTransacoes').querySelector('thead').innerHTML = `<tr>
      <th>Data</th><th>Modelo</th><th>Tipo</th>
      ${temParceira ? '<th>Valor total</th>' : ''}
      <th>Valor modelo</th>
      ${mostraAgencia ? '<th>Agência</th>' : ''}
      ${temParceira ? '<th>Agência parceira</th>' : ''}
      <th>Método</th><th>Status</th><th>Cliente</th></tr>`;

    const tbody = $('tableTransacoes').querySelector('tbody');
    tbody.innerHTML = (lista.rows || []).map(r => {
      const cb = r.status === 'chargeback';
      const cor = cb ? '#dc2626' : '#16a34a';
      return `<tr>
        <td>${fmtDiaSP(r.created_at)}<br><small style="opacity:.6">${fmtHora(r.created_at)}</small></td>
        <td>${escapeHtml(r.modelo_nome || '—')}</td>
        <td>${tipoBadge(r.tipo)}</td>
        ${temParceira ? `<td style="font-weight:600;${cb ? 'text-decoration:line-through' : ''}">${money(r.valor_bruto)}</td>` : ''}
        <td style="color:${cor};font-weight:700;${cb ? 'text-decoration:line-through' : ''}">${money(r.valor_modelo)}</td>
        ${mostraAgencia ? `<td style="color:#7c3aed;font-weight:600;${cb ? 'text-decoration:line-through' : ''}">${money(r.agency_fee)}</td>` : ''}
        ${temParceira ? `<td style="color:#0369a1;font-weight:600;${cb ? 'text-decoration:line-through' : ''}">${money(r.parceira_fee)}</td>` : ''}
        <td>${gwBadge(r.gateway)}</td>
        <td>${statusCell(r)}</td>
        <td style="opacity:.6">#${r.cliente_id ?? '—'}</td>
      </tr>`;
    }).join('') || `<tr><td colspan="${numColunas}" style="text-align:center;opacity:0.5">Sem transações</td></tr>`;

    _txTotalPages = lista.totalPages || 1;
    renderTxPagination();

  } catch (err) {
    console.error('Erro transacoes:', err);
  }
}

function renderTxPagination() {
  const el = $('transacoesPagination');
  if (!el) return;
  if (_txTotalPages <= 1) { el.innerHTML = ''; return; }
  let html = '';
  for (let p = 1; p <= _txTotalPages; p++) {
    html += `<button class="btn ${p === _txPage ? 'btn-primary' : 'btn-ghost'}" style="min-width:36px" onclick="_txPage=${p};carregarTransacoes()">${p}</button>`;
  }
  el.innerHTML = html;
}

// ---------- PARCERIA ----------

async function acederModoSuporte(id) {
  if (!confirm('Entrar no painel desta agência em modo suporte? O acesso fica registrado e dura 1 hora.')) return;
  try {
    const data = await postJSON(`/agency/dashboard/parceria/${id}/suporte`, {});
    // token vai no fragmento (#), que não é enviado ao servidor
    window.open('/agencias/agency-dashboard.html#imp=' + encodeURIComponent(data.token), '_blank');
  } catch (e) { toast('Erro: ' + e.message, 'error'); }
}

pageLoaders.parceria = async function () {
  $('parceriaSuporte').innerHTML = _parcerias.map(p => `
    <button class="btn btn-primary" onclick="acederModoSuporte(${p.id})">Aceder DashBoard modo suporte${_parcerias.length > 1 ? ' — ' + escapeHtml(p.nome) : ''}</button>`).join('');
  const select = $('parceriaMes');
  if (!select.options.length) populateMonthSelect(select);
  select.onchange = carregarParceria;
  await carregarParceria();
};

async function carregarParceria() {
  const diaBR = d => d ? String(d).substring(0, 10).split('-').reverse().join('/') : '';
  try {
    const data = await fetchJSON(`/agency/dashboard/parceria?mes=${$('parceriaMes').value}`);

    $('par-bruto').textContent    = money(data.totais.vendas_brutas);
    $('par-total').textContent    = money(data.totais.parceria);
    $('par-liberado').textContent = money(data.totais.liberado_no_mes);
    $('par-pendente').textContent = money(data.totais.pendente);

    $('tableParceria').querySelector('tbody').innerHTML = data.dias.map(r => {
      let previsao = '—';
      if (r.pendente > 0) {
        if (r.proxima_liberacao) {
          previsao = diaBR(r.proxima_liberacao);
        } else {
          // Stripe ainda sem data confirmada: estima compra + 30 dias
          const d = new Date(r.dia + 'T00:00:00Z');
          d.setUTCDate(d.getUTCDate() + 30);
          previsao = diaBR(d.toISOString()) + ' (estimada)';
        }
      }
      return `<tr>
        <td>${diaBR(r.dia)}</td>
        <td>${money(r.vendas_brutas)}</td>
        <td>${money(r.parceria)}</td>
        <td>${money(r.liberado)}</td>
        <td>${money(r.pendente)}</td>
        <td>${previsao}</td>
      </tr>`;
    }).join('') || emptyRow(6);
  } catch (err) {
    console.error('Erro parceria:', err);
    toast('Erro ao carregar a parceria', 'error');
  }
}

// ---------- LINK DE CONVITE ----------

async function carregarConvite() {
  try {
    const d = await fetchJSON('/agency/dashboard/convite');
    $('conviteLink').value = d.link;
  } catch (e) { $('conviteLink').value = 'Erro ao carregar o link'; }
}

async function copiarConvite() {
  const v = $('conviteLink').value;
  try { await navigator.clipboard.writeText(v); toast('Link copiado', 'success'); }
  catch (_) { $('conviteLink').select(); document.execCommand('copy'); toast('Link copiado', 'success'); }
}

async function regenerarConvite() {
  if (!confirm('Gerar um novo link? O link atual deixará de funcionar.')) return;
  try {
    const d = await postJSON('/agency/dashboard/convite/regenerar', {});
    $('conviteLink').value = d.link;
    toast('Novo link gerado', 'success');
  } catch (e) { toast('Erro: ' + e.message, 'error'); }
}

// ---------- CHAMADOS ----------

const CHM_STATUS = {
  aberto: { label: 'Aberto', bg: '#fff0e8', cor: '#e67e22' },
  em_tratamento: { label: 'Em tratamento', bg: '#e8f0ff', cor: '#2c5fe6' },
  fechado: { label: 'Fechado', bg: '#e6f9ee', cor: '#1a7a40' }
};
const CHM_BASE = '/agency/dashboard/chamados';
let _chmAberto = null;

function chmBadge(st) {
  const x = CHM_STATUS[st] || { label: st, bg: '#f3f3f3', cor: '#666' };
  return `<span style="background:${x.bg};color:${x.cor};padding:2px 10px;border-radius:20px;font-size:12px;font-weight:700;">${x.label}</span>`;
}
function chmTamanho(b) {
  if (!b) return '';
  return b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
}
function chmAnexosHtml(anexos) {
  if (!anexos || !anexos.length) return '';
  return `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">` + anexos.map(a => {
    const nome = escapeHtml(a.nome);
    if ((a.mime || '').startsWith('image/'))
      return `<a href="${a.url}" target="_blank" rel="noopener" title="${nome}"><img src="${a.url}" alt="${nome}" style="width:96px;height:96px;object-fit:cover;border-radius:8px;border:1px solid #e5d9ff;"></a>`;
    const icone = (a.mime || '').startsWith('video/') ? '🎬' : '📄';
    return `<a href="${a.url}" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;gap:6px;border:1px solid #e5d9ff;border-radius:8px;padding:6px 10px;font-size:12px;color:#6f3cff;text-decoration:none;">${icone} ${nome} <small style="color:#9b87b8">${chmTamanho(a.tamanho)}</small></a>`;
  }).join('') + `</div>`;
}

// Lista de arquivos escolhidos (com botão de remover)
function chmRenderArquivos(inputId, listId) {
  const input = $(inputId), lista = $(listId);
  if (!input || !lista) return;
  const files = Array.from(input.files || []);
  lista.innerHTML = files.map((f, i) => `
    <div class="chm-arq">
      <span>${f.type.startsWith('image/') ? '🖼️' : f.type.startsWith('video/') ? '🎬' : '📄'}</span>
      <span class="chm-arq-nome">${escapeHtml(f.name)}</span>
      <small>${chmTamanho(f.size)}</small>
      <button type="button" title="Remover" onclick="chmRemoverArquivo('${inputId}','${listId}',${i})">✕</button>
    </div>`).join('');
}

function chmRemoverArquivo(inputId, listId, idx) {
  const input = $(inputId);
  const dt = new DataTransfer();
  Array.from(input.files).forEach((f, i) => { if (i !== idx) dt.items.add(f); });
  input.files = dt.files;
  chmRenderArquivos(inputId, listId);
}

function chmLigarArquivos(inputId, dropId, listId) {
  const input = $(inputId), drop = dropId ? $(dropId) : null;
  if (!input) return;
  input.addEventListener('change', () => chmRenderArquivos(inputId, listId));
  if (!drop) return;
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('drag'); }));
  drop.addEventListener('drop', e => {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      input.files = e.dataTransfer.files;
      chmRenderArquivos(inputId, listId);
    }
  });
}

document.addEventListener('DOMContentLoaded', () => chmLigarArquivos('chmArquivos', 'chmDrop', 'chmArquivosLista'));

pageLoaders.chamados = function () {
  chmVoltar();
  chmCarregar();
};

function chmMostrarNovo() { $('chmNovo').style.display = 'block'; $('chmTitulo').focus(); }
function chmFiltrar(st) { $('chmFiltroStatus').value = st; chmCarregar(); }

async function chmCarregar() {
  try {
    const st = $('chmFiltroStatus').value;
    const d = await fetchJSON(CHM_BASE + (st ? `?status=${st}` : ''));
    for (const k of ['aberto', 'em_tratamento', 'fechado']) $('chmK-' + k).textContent = d.resumo[k] ?? 0;
    document.querySelector('#chmTabela tbody').innerHTML = d.chamados.length
      ? d.chamados.map(c => `
        <tr style="cursor:pointer;" onclick="chmAbrir(${c.id})">
          <td>#${c.id}</td>
          <td><strong>${escapeHtml(c.titulo)}</strong>${c.ultimo_autor === 'admin' && c.status !== 'fechado' ? ' <span style="font-size:11px;background:#e6f9ee;color:#1a7a40;border-radius:10px;padding:1px 8px;">resposta da Velvet</span>' : ''}</td>
          <td>${escapeHtml(c.tipo_label)}</td>
          <td>${chmBadge(c.status)}</td>
          <td>${fmtDateTime(c.criado_em)}</td>
          <td>${fmtDateTime(c.atualizado_em)}</td>
          <td>${c.anexos ? '📎 ' + c.anexos : '—'}</td>
        </tr>`).join('')
      : emptyRow(7);
  } catch (e) { toast('Erro ao carregar chamados: ' + e.message, 'error'); }
}

async function chmEnviarNovo() {
  const titulo = $('chmTitulo').value.trim();
  const descricao = $('chmDescricao').value.trim();
  if (!titulo) return toast('Informe o título', 'error');
  if (!descricao && !$('chmArquivos').files.length) return toast('Descreva o pedido ou anexe um arquivo', 'error');

  const fd = new FormData();
  fd.append('tipo', $('chmTipo').value);
  fd.append('titulo', titulo);
  fd.append('descricao', descricao);
  for (const f of $('chmArquivos').files) fd.append('arquivos', f);

  const btn = $('chmBtnEnviar');
  btn.disabled = true; btn.textContent = 'Enviando...';
  try {
    const res = await authFetch(CHM_BASE, { method: 'POST', body: fd });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.erro || `HTTP ${res.status}`);
    toast('Chamado aberto', 'success');
    $('chmTitulo').value = ''; $('chmDescricao').value = ''; $('chmArquivos').value = ''; $('chmArquivosLista').innerHTML = '';
    $('chmNovo').style.display = 'none';
    chmCarregar();
    chmAbrir(d.id);
  } catch (e) { toast('Erro: ' + e.message, 'error'); }
  btn.disabled = false; btn.textContent = 'Enviar chamado';
}

function chmVoltar() {
  _chmAberto = null;
  $('chmDetalhe').style.display = 'none';
  $('chmLista').style.display = '';
}

async function chmAbrir(id) {
  try {
    const c = await fetchJSON(`${CHM_BASE}/${id}`);
    _chmAberto = id;
    $('chmLista').style.display = 'none';
    const box = $('chmDetalhe');
    box.style.display = '';
    const msgs = c.mensagens.map(m => {
      const meu = m.autor === 'agencia';
      return `
        <div style="display:flex;justify-content:${meu ? 'flex-end' : 'flex-start'};margin-bottom:10px;">
          <div style="max-width:78%;background:${meu ? '#f3edff' : '#e6f9ee'};border-radius:12px;padding:10px 14px;">
            <div style="font-size:11px;color:#9b87b8;margin-bottom:4px;">${meu ? 'Você' : 'Velvet'} · ${fmtDateTime(m.criado_em)}</div>
            ${m.texto ? `<div style="font-size:13px;white-space:pre-wrap;">${escapeHtml(m.texto)}</div>` : ''}
            ${chmAnexosHtml(m.anexos)}
          </div>
        </div>`;
    }).join('');
    const responder = c.status === 'fechado'
      ? '<p style="font-size:13px;color:var(--text-muted);">Este chamado está fechado. Se precisar de algo novo, abra um novo chamado.</p>'
      : `
        <textarea id="chmResposta" class="chm-textarea" rows="3" maxlength="8000" placeholder="Escreva uma mensagem..." style="min-height:90px;"></textarea>
        <div id="chmRespLista" class="chm-arquivos" style="margin-top:8px;"></div>
        <div class="chm-resp-acoes">
          <label class="chm-anexar-btn" id="chmRespDrop" for="chmRespArquivos">📎 Anexar arquivos</label>
          <input type="file" id="chmRespArquivos" multiple accept="image/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.zip" style="display:none">
          <button class="btn btn-primary" id="chmBtnResp" onclick="chmResponder(${c.id})">Enviar</button>
        </div>`;
    box.innerHTML = `
      <button class="btn btn-ghost" onclick="chmVoltar(); chmCarregar();" style="margin-bottom:12px;">← Voltar aos chamados</button>
      <div class="card">
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:6px;">
          <h3 style="margin:0;">#${c.id} · ${escapeHtml(c.titulo)}</h3>
          ${chmBadge(c.status)}
          <span style="font-size:12px;color:#9b87b8;">${escapeHtml(c.tipo_label)} · aberto em ${fmtDateTime(c.criado_em)}</span>
        </div>
        <div style="margin:16px 0;">${msgs}</div>
        ${responder}
      </div>`;
    chmLigarArquivos('chmRespArquivos', 'chmRespDrop', 'chmRespLista');
  } catch (e) { toast('Erro ao abrir chamado: ' + e.message, 'error'); }
}

async function chmResponder(id) {
  const texto = $('chmResposta').value.trim();
  const arquivos = $('chmRespArquivos').files;
  if (!texto && !arquivos.length) return toast('Escreva uma mensagem ou anexe um arquivo', 'error');
  const fd = new FormData();
  fd.append('texto', texto);
  for (const f of arquivos) fd.append('arquivos', f);
  const btn = $('chmBtnResp');
  btn.disabled = true; btn.textContent = 'Enviando...';
  try {
    const res = await authFetch(`${CHM_BASE}/${id}/mensagens`, { method: 'POST', body: fd });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.erro || `HTTP ${res.status}`);
    chmAbrir(id);
  } catch (e) { toast('Erro: ' + e.message, 'error'); btn.disabled = false; btn.textContent = 'Enviar'; }
}

// ---------- CHAT AGENCIAS ----------

const CHA = '/api/agencia/chatters';
let _chaEquipe = [];
const CHA_MOTIVOS = { desconexao: 'Fechou ou perdeu conexão', botao: 'Botão Sair', admin: 'Encerrado pela Velvet' };

function chaDataHora(v) {
  return v ? new Date(v).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
}
function chaHora(v) {
  return v ? new Date(v).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }) : '—';
}
function chaDur(seg) {
  const min = Math.floor(Number(seg || 0) / 60), h = Math.floor(min / 60);
  return h ? `${h}h${String(min % 60).padStart(2, '0')}` : `${min} min`;
}
function chaDiaBR(d) { const [a, m, x] = d.split('-'); return `${x}/${m}/${a}`; }
function chaQuem(p) { return `${escapeHtml(p.chatter_nome)} <small>(${escapeHtml(p.chatter_codigo)})</small>`; }

pageLoaders['chat-agencias'] = async function () {
  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  const [a, m] = hoje.split('-').map(Number);
  const ini = hoje.slice(0, 8) + '01';
  const fim = hoje.slice(0, 8) + String(new Date(a, m, 0).getDate()).padStart(2, '0');
  if (!$('chaDe').value) { $('chaDe').value = ini; $('chaAte').value = fim; }
  if (!$('chaVDe').value) { $('chaVDe').value = ini; $('chaVAte').value = hoje; }
  await chaCarregarEquipe();
  await Promise.all([chaCarregarRegistro(), chaCarregarVendas()]);
};

async function chaCarregarEquipe() {
  try {
    const { chatters } = await fetchJSON(CHA);
    _chaEquipe = chatters;
    document.querySelector('#chaEquipe tbody').innerHTML = chatters.length
      ? chatters.map(c => `
        <tr>
          <td><strong>${escapeHtml(c.codigo)}</strong></td>
          <td>${escapeHtml(c.nome)}</td>
          <td>${c.ativo ? 'Ativo' : 'Inativo'}</td>
          <td>${chaDataHora(c.ultima_entrada)}</td>
          <td>
            <button class="btn btn-sm btn-primary" onclick="chaAbrirForm(${c.id})">Editar</button>
            <button class="btn btn-sm" onclick="chaAlternar(${c.id})">${c.ativo ? 'Desativar' : 'Reativar'}</button>
          </td>
        </tr>`).join('')
      : emptyRow(5);
    for (const id of ['chaPessoa', 'chaVPessoa']) {
      const sel = $(id), v = sel.value;
      sel.innerHTML = '<option value="">Toda a equipe</option>' + chatters.map(c => `<option value="${c.id}">${escapeHtml(c.nome)}</option>`).join('');
      sel.value = v;
    }
  } catch (e) { toast('Erro ao carregar a equipe: ' + e.message, 'error'); }
}

function chaAbrirForm(id) {
  const p = _chaEquipe.find(c => c.id === id);
  $('chaId').value = p?.id || '';
  $('chaNome').value = p?.nome || '';
  $('chaCodigo').value = p?.codigo || '';
  $('chaCodigo').disabled = Boolean(p);
  $('chaPin').value = '';
  $('chaPinRotulo').textContent = p ? 'Novo PIN (vazio mantém o atual)' : 'PIN (4 a 8 números)';
  $('chaForm').style.display = 'block';
}

async function chaSalvar() {
  const id = $('chaId').value;
  const corpo = { nome: $('chaNome').value.trim(), pin: $('chaPin').value.trim() };
  try {
    if (id) await putJSON(`${CHA}/${id}`, corpo);
    else await postJSON(CHA, { ...corpo, codigo: $('chaCodigo').value.trim() });
    toast('Cadastro salvo', 'success');
    $('chaForm').style.display = 'none';
    chaCarregarEquipe();
  } catch (e) { toast('Erro: ' + e.message, 'error'); }
}

async function chaAlternar(id) {
  const p = _chaEquipe.find(c => c.id === id);
  if (!p) return;
  if (p.ativo && !confirm(`Desativar ${p.nome}? Se estiver no chat, a sessão é encerrada.`)) return;
  try { await putJSON(`${CHA}/${id}`, { ativo: !p.ativo }); chaCarregarEquipe(); }
  catch (e) { toast('Erro: ' + e.message, 'error'); }
}

function chaToggle(id) {
  document.querySelectorAll(`tr[data-det="${id}"]`).forEach(tr => { tr.style.display = tr.style.display === 'none' ? '' : 'none'; });
  const s = document.getElementById(`chaSeta-${id}`);
  if (s) s.textContent = s.textContent === '▶' ? '▼' : '▶';
}

async function chaCarregarRegistro() {
  const params = new URLSearchParams({ de: $('chaDe').value, ate: $('chaAte').value, chatter_id: $('chaPessoa').value });
  try {
    const d = await fetchJSON(`${CHA}/sessoes-resumo?` + params);
    document.querySelector('#chaRegistro tbody').innerHTML = d.dias.length
      ? d.dias.map(x => {
          const id = `${x.dia}-${x.chatter_id}`;
          const det = x.sessoes.map(s => `
            <tr data-det="${id}" style="display:none;background:rgba(124,58,237,.05);">
              <td></td>
              <td colspan="2" style="padding-left:24px;">↳ ${escapeHtml(s.modelo_nome)}</td>
              <td>${chaHora(s.entrou_em)} → ${s.saiu_em ? chaHora(s.saiu_em) : 'no chat agora'}</td>
              <td colspan="2">${escapeHtml(CHA_MOTIVOS[s.motivo_saida] || '—')}</td>
              <td>${chaDur(s.segundos)}</td>
            </tr>`).join('');
          return `
            <tr style="cursor:pointer;" onclick="chaToggle('${id}')">
              <td><span id="chaSeta-${id}">▶</span></td>
              <td>${chaDiaBR(x.dia)}</td>
              <td>${chaQuem(x)}</td>
              <td>${x.modelos} modelo(s)</td>
              <td>${chaHora(x.primeira_entrada)}</td>
              <td>${x.ultima_saida ? chaHora(x.ultima_saida) : 'no chat agora'}</td>
              <td><strong>${chaDur(x.segundos)}</strong></td>
            </tr>${det}`;
        }).join('')
      : emptyRow(7);
    $('chaResumoTitulo').textContent = `Resumo do dia ${chaDiaBR(d.de)} ao dia ${chaDiaBR(d.ate)} (${d.dias_periodo} dias)`;
    document.querySelector('#chaResumo tbody').innerHTML = d.resumo.length
      ? d.resumo.map(r => `
        <tr>
          <td>${chaQuem(r)}</td>
          <td>${r.dias_trabalhados}</td>
          <td>${r.dias_nao_trabalhados}</td>
          <td>${chaDur(r.segundos_total)}</td>
          <td><strong>${r.dias_trabalhados ? chaDur(r.media_segundos) : '—'}</strong></td>
        </tr>`).join('')
      : emptyRow(5);
  } catch (e) { toast('Erro ao carregar o registro: ' + e.message, 'error'); }
}

async function chaCarregarVendas() {
  const params = new URLSearchParams({ de: $('chaVDe').value, ate: $('chaVAte').value, chatter_id: $('chaVPessoa').value });
  try {
    const d = await fetchJSON(`${CHA}/vendas?` + params);
    $('chaVQtd').textContent = d.total.quantidade;
    $('chaVValor').textContent = money(d.total.valor);
    document.querySelector('#chaVPessoaTab tbody').innerHTML = d.por_pessoa.length
      ? d.por_pessoa.map((p, i) => `<tr><td>${i + 1}</td><td>${chaQuem(p)}</td><td>${p.quantidade}</td><td><strong>${money(p.valor)}</strong></td></tr>`).join('')
      : emptyRow(4);
    document.querySelector('#chaVendas tbody').innerHTML = d.vendas.length
      ? d.vendas.map(v => `
        <tr>
          <td>${chaDataHora(v.pago_em)}</td>
          <td>${chaQuem(v)}</td>
          <td>${escapeHtml(v.modelo_nome || 'Modelo ' + v.modelo_id)}</td>
          <td>#${v.cliente_id}</td>
          <td>${escapeHtml(v.metodo_pagamento || '—')}</td>
          <td>${money(v.valor)}</td>
        </tr>`).join('')
      : emptyRow(6);
  } catch (e) { toast('Erro ao carregar as vendas: ' + e.message, 'error'); }
}

// ---------- OCORRÊNCIAS (consulta) ----------

const OC_TIPO_MAP = {
  vip_nao_liberou: 'VIP não liberou', propaganda: 'Propaganda enganosa',
  arrependimento: 'Arrependimento', modelo_errada: 'Influencer errada',
  midia_nao_desbloqueou: 'Mídia não desbloqueou', midia_errada: 'Mídia errada',
  cancelamento_vip: 'Cancelamento VIP'
};
const OC_STATUS_LABEL = { aberta: 'Aberta', pendente: 'Em análise', fechada: 'Encerrada' };

pageLoaders.ocorrencias = () => carregarOcorrencias(1);

let _ocDebounce;
function debounceOcorrencias() {
  clearTimeout(_ocDebounce);
  _ocDebounce = setTimeout(() => carregarOcorrencias(1), 400);
}

async function carregarOcorrencias(page = 1) {
  const lista = $('ocLista'), pag = $('ocPaginacao');
  lista.innerHTML = '<p>Carregando...</p>';
  pag.innerHTML = '';
  try {
    const params = new URLSearchParams({ page, status: $('ocFiltroStatus').value });
    const q = $('ocFiltroSearch').value.trim();
    if (q) params.set('search', q);
    const data = await fetchJSON('/agency/dashboard/ocorrencias?' + params);

    if (!data.rows.length) { lista.innerHTML = '<p>Nenhuma ocorrência encontrada.</p>'; return; }

    lista.innerHTML = data.rows.map(oc => {
      const bg = { aberta: '#fff0e8', pendente: '#e8f0ff', fechada: '#e6f9ee' }[oc.status] || '#f3f3f3';
      const cor = { aberta: '#e67e22', pendente: '#2c5fe6', fechada: '#1a7a40' }[oc.status] || '#666';
      const hist = (oc.historico || []).map(h => `
        <div style="padding:6px 0;border-top:1px dashed #e5d9ff;">
          <div style="font-size:11px;color:#9b87b8;">${fmtDateTime(h.criado_em)}</div>
          <div style="font-size:13px;white-space:pre-wrap;">${escapeHtml(h.resposta || '')}</div>
        </div>`).join('');
      return `
        <div class="card" style="margin-bottom:10px;">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
            <strong>${escapeHtml(OC_TIPO_MAP[oc.tipo] || oc.tipo)}</strong>
            <span style="background:${bg};color:${cor};padding:2px 10px;border-radius:20px;font-size:12px;font-weight:700;">${OC_STATUS_LABEL[oc.status] || oc.status}</span>
            <span style="color:#9b87b8;font-size:12px;">${fmtDateTime(oc.created_at)}</span>
            <span style="margin-left:auto;font-size:13px;">#${oc.id}</span>
          </div>
          <div style="font-size:13px;margin-bottom:4px;">Cliente: <strong>${escapeHtml(oc.nome_completo || '—')}</strong> · ${escapeHtml(oc.email || '—')} · ID ${oc.cliente_id ?? '—'}</div>
          ${oc.modelo_nome ? `<div style="font-size:13px;margin-bottom:4px;">Modelo: <strong>${escapeHtml(oc.modelo_nome)}</strong></div>` : ''}
          ${oc.descricao ? `<div style="font-size:13px;margin-bottom:8px;white-space:pre-wrap;">${escapeHtml(oc.descricao)}</div>` : ''}
          ${hist ? `<div style="background:#f8f5ff;border:1px solid #e5d9ff;border-radius:8px;padding:8px 12px;"><div style="font-size:12px;font-weight:700;color:#6f3cff;">Resposta da Velvet</div>${hist}</div>` : ''}
        </div>`;
    }).join('');

    const total = Math.ceil(data.total / data.per_page);
    for (let i = 1; total > 1 && i <= total; i++) {
      const b = document.createElement('button');
      b.className = 'btn' + (i === page ? ' btn-primary' : ' btn-ghost');
      b.textContent = i;
      b.onclick = () => carregarOcorrencias(i);
      pag.appendChild(b);
    }
  } catch (e) {
    lista.innerHTML = `<p style="color:red;">Erro: ${escapeHtml(e.message)}</p>`;
  }
}

// ---------- PPV ----------

const ppvSel = new Set();

pageLoaders.ppv = async function () {
  const sel = $('ppvModelo');
  try {
    const rows = await fetchJSON('/api/agencia/ppv/modelos');
    sel.innerHTML = rows.map(m => `<option value="${m.modelo_id}" data-vips="${m.vips}">${escapeHtml(m.nome)}</option>`).join('');
    if (!rows.length) { $('ppvGrid').innerHTML = '<span style="opacity:.6">Nenhuma modelo</span>'; return; }
    ppvTrocarModelo();
  } catch (e) {
    console.error(e);
    toast('Erro ao carregar modelos', 'error');
  }
};

async function ppvTrocarModelo() {
  const sel = $('ppvModelo');
  const id = sel.value;
  ppvSel.clear();
  ppvAtualizarContador();
  const vips = sel.selectedOptions[0]?.dataset.vips ?? 0;
  $('ppvVips').textContent = `${vips} assinante(s) VIP ativo(s) receberão este PPV`;
  const grid = $('ppvGrid');
  grid.innerHTML = '<span style="opacity:.6">Carregando...</span>';
  try {
    const rows = await fetchJSON(`/api/agencia/ppv/conteudos/${id}`);
    if (!rows.length) { grid.innerHTML = '<span style="opacity:.6">Esta modelo não tem conteúdos de venda.</span>'; return; }
    grid.innerHTML = rows.map(c => `
      <div class="ppv-item" onclick="ppvToggle(${c.id}, this)">
        <img src="${escapeHtml(c.thumbnail_url || c.url)}" loading="lazy" alt="">
        ${c.tipo === 'video' ? '<span class="ppv-video">▶</span>' : ''}
      </div>`).join('');
  } catch (e) {
    grid.innerHTML = '<span style="opacity:.6">Erro ao carregar conteúdos</span>';
  }
}

function ppvToggle(id, el) {
  if (ppvSel.has(id)) { ppvSel.delete(id); el.classList.remove('selected'); }
  else { ppvSel.add(id); el.classList.add('selected'); }
  ppvAtualizarContador();
}

function ppvAtualizarContador() {
  $('ppvContador').textContent = `Selecionadas: ${ppvSel.size}`;
}

async function ppvEnviar() {
  const modelo_id = Number($('ppvModelo').value);
  const texto = $('ppvTexto').value.trim();
  const preco = Number($('ppvPreco').value || 0);
  if (!modelo_id) return toast('Selecione a modelo', 'error');
  if (!texto) return toast('Escreva a mensagem', 'error');
  if (ppvSel.size && preco <= 0) return toast('Informe o preço', 'error');
  const nome = $('ppvModelo').selectedOptions[0].textContent;
  if (!confirm(`Enviar este PPV no chat de ${nome} para todos os assinantes VIP?`)) return;

  const btn = $('ppvBtnEnviar');
  btn.disabled = true;
  try {
    const data = await postJSON('/api/agencia/ppv/enviar', { modelo_id, texto, preco, conteudos: [...ppvSel] });
    $('ppvProgresso').style.display = 'block';
    let fim = false;
    while (!fim) {
      await new Promise(r => setTimeout(r, 1200));
      const j = await fetchJSON(`/api/agencia/ppv/status/${data.jobId}`);
      $('ppvBarra').style.width = (j.percentual || 0) + '%';
      $('ppvStatus').textContent = `Enviando ${j.processados}/${j.total} — enviados ${j.enviados}, falhas ${j.falhas}`;
      if (j.status === 'concluido') {
        fim = true;
        toast(`PPV enviado para ${j.enviados} assinante(s)`, 'success');
        $('ppvTexto').value = ''; $('ppvPreco').value = '';
        ppvTrocarModelo();
      } else if (j.status === 'erro') {
        fim = true;
        toast(j.error || 'Erro no envio', 'error');
      }
    }
  } catch (e) {
    toast('Erro: ' + e.message, 'error');
  } finally {
    btn.disabled = false;
    setTimeout(() => { $('ppvProgresso').style.display = 'none'; $('ppvBarra').style.width = '0'; }, 2500);
  }
}

// ---------- RESTRIÇÕES DE CLIENTES ----------

let rcPaginaAtual = 1;

pageLoaders['restricoes-cliente'] = () => rcCarregar(1);

async function rcCarregar(pagina = 1) {
  rcPaginaAtual = pagina;
  const q = $('rcFiltro')?.value.trim() || '';
  try {
    const data = await fetchJSON(`/agency/dashboard/restricoes-cliente?page=${pagina}&q=${encodeURIComponent(q)}`);
    $('rcBody').innerHTML = (data.rows || []).map(r => `
      <tr>
        <td>${r.id}</td>
        <td>
          <div>${escapeHtml(r.cliente_email)}</div>
          ${r.cliente_nome ? `<small style="color:var(--text-muted)">${escapeHtml(r.cliente_nome)}</small> ` : ''}
          <small style="color:var(--text-muted)">ID: ${r.cliente_id}</small>
        </td>
        <td>
          <div>${escapeHtml(r.modelo_nome)}</div>
          <small style="color:var(--text-muted)">ID: ${r.modelo_id}</small>
        </td>
        <td>${escapeHtml(r.motivo || '—')}</td>
        <td>${new Date(r.criado_em).toLocaleString('pt-BR')}</td>
        <td>${r.pode_remover
          ? `<button class="btn" style="background:#dc2626;color:#fff;font-size:12px;padding:4px 10px;" onclick="rcRemover(${r.id})">Remover</button>`
          : '<small style="color:var(--text-muted)">Definida pela Velvet</small>'}</td>
      </tr>
    `).join('') || emptyRow(6);

    const pag = $('rcPaginacao');
    pag.innerHTML = '';
    for (let i = 1; i <= (data.totalPages || 1); i++) {
      const btn = document.createElement('button');
      btn.className = 'btn' + (i === pagina ? ' btn-primary' : ' btn-ghost');
      btn.textContent = i;
      btn.onclick = () => rcCarregar(i);
      pag.appendChild(btn);
    }
  } catch (e) {
    console.error(e);
    toast('Erro ao carregar restrições', 'error');
  }
}

async function rcRemover(id) {
  if (!confirm('Remover esta restrição? O cliente voltará a ver o perfil da modelo.')) return;
  try {
    await deleteJSON(`/agency/dashboard/restricoes-cliente/${id}`);
    toast('Restrição removida', 'success');
    rcCarregar(rcPaginaAtual);
  } catch (err) {
    toast('Erro: ' + err.message, 'error');
  }
}

async function rcCriarRestricao() {
  const clienteId = $('rcClienteId').value;
  const modeloId = $('rcModeloId').value;
  const motivo = $('rcMotivo').value.trim();
  if (!clienteId || !modeloId) { toast('Selecione o cliente e a modelo', 'error'); return; }
  if (!confirm('Bloquear este cliente? Ele deixará de ver o perfil desta modelo.')) return;

  try {
    await postJSON('/agency/dashboard/restricoes-cliente', {
      cliente_id: Number(clienteId), modelo_id: Number(modeloId), motivo
    });
    toast('Restrição criada com sucesso', 'success');
    ['rcBuscaCliente', 'rcBuscaModelo', 'rcMotivo', 'rcClienteId', 'rcModeloId'].forEach(i => { $(i).value = ''; });
    ['rcClienteTag', 'rcModeloTag'].forEach(i => { $(i).style.display = 'none'; });
    rcCarregar(1);
  } catch (err) {
    toast('Erro: ' + err.message, 'error');
  }
}

function rcAutocomplete(inputId, sugId, tagId, hiddenId, apiPath, labelFn, buscarVazio = false) {
  const input = $(inputId), sug = $(sugId), tag = $(tagId), hidden = $(hiddenId);
  if (!input) return;

  const buscar = async () => {
    const q = input.value.trim();
    if (!q && !buscarVazio) { sug.style.display = 'none'; return; }
    try {
      const rows = await fetchJSON(`/agency/dashboard/${apiPath}?q=${encodeURIComponent(q)}`);
      if (!rows.length) { sug.style.display = 'none'; return; }
      sug.innerHTML = rows.map(r => `
        <div data-id="${r.cliente_id || r.modelo_id}" data-label="${escapeHtml(labelFn(r))}"
          style="padding:10px 14px;cursor:pointer;border-bottom:1px solid #e5e7eb;font-size:13px;color:#111;background:#fff;"
          onmouseover="this.style.background='#f3f4f6'" onmouseout="this.style.background='#fff'">
          ${escapeHtml(labelFn(r))}
        </div>`).join('');
      sug.style.cssText = 'display:block;position:absolute;top:100%;left:0;right:0;background:#fff;border:1px solid #d1d5db;border-radius:8px;z-index:9999;max-height:220px;overflow-y:auto;box-shadow:0 4px 12px rgba(0,0,0,0.15);';
      sug.querySelectorAll('div').forEach(el => {
        el.addEventListener('click', () => {
          hidden.value = el.dataset.id;
          input.value = el.dataset.label;
          tag.textContent = '✓ ID: ' + el.dataset.id;
          tag.style.display = 'block';
          sug.style.display = 'none';
        });
      });
    } catch {}
  };

  let timer;
  input.addEventListener('input', () => { hidden.value = ''; tag.style.display = 'none'; clearTimeout(timer); timer = setTimeout(buscar, 300); });
  if (buscarVazio) input.addEventListener('focus', buscar);
  document.addEventListener('click', e => { if (!sug.contains(e.target) && e.target !== input) sug.style.display = 'none'; });
}

document.addEventListener('DOMContentLoaded', () => {
  rcAutocomplete('rcBuscaCliente', 'rcSugCliente', 'rcClienteTag', 'rcClienteId',
    'restricoes-cliente/busca-cliente',
    r => `${r.email}${r.nome_completo ? ' — ' + r.nome_completo : ''} (ID ${r.cliente_id})`);
  rcAutocomplete('rcBuscaModelo', 'rcSugModelo', 'rcModeloTag', 'rcModeloId',
    'restricoes-cliente/busca-modelo',
    r => `${r.nome_exibicao} (ID ${r.modelo_id})`, true);
});

// ---------- OFERTAS ----------

pageLoaders.ofertas = async function () {
  await popularSelectModeloSeVazio('ofertasModeloSelect');
  carregarOfertasAgency();
};

let _ofertaValorBase = null;

function atualizarPreviewOferta() {
  const el = $('ofertaPreview');
  if (!el) return;
  if (_ofertaValorBase == null) { el.textContent = ''; return; }
  const minimo = Math.max(6, Number((_ofertaValorBase * 0.5).toFixed(2)));
  const maxDesc = Math.max(0, Math.floor((1 - minimo / _ofertaValorBase) * 100));
  const d = Number($('formNovaOferta').desconto.value);
  let txt = `Valor mínimo permitido: ${money(minimo)} (desconto máx. ~${maxDesc}%)`;
  if (Number.isFinite(d) && $('formNovaOferta').desconto.value !== '') {
    const promo = Number((_ofertaValorBase * (1 - d / 100)).toFixed(2));
    txt = `Com ${d}% de desconto: ${money(promo)}` + (promo < minimo ? ' — abaixo do mínimo permitido' : '') + ` · ${txt}`;
  }
  el.textContent = txt;
}

async function abrirFormNovaOferta() {
  $('formNovaOferta').reset();
  $('formNovaOfertaCard').style.display = 'block';
  $('ofertaValorBase').textContent = '...';
  $('ofertaPreview').textContent = '';
  _ofertaValorBase = null;
  const modeloId = Number($('ofertasModeloSelect').value);
  if (!modeloId) { $('ofertaValorBase').textContent = '--'; return; }
  try {
    const plano = await fetchJSON(`/agency/dashboard/assinaturas?modelo_id=${modeloId}`);
    _ofertaValorBase = Number(plano.valor_mensal);
    $('ofertaValorBase').textContent = money(_ofertaValorBase) + ' / mês';
    atualizarPreviewOferta();
  } catch (err) {
    $('ofertaValorBase').textContent = '--';
  }
}

async function carregarOfertasAgency() {
  const modeloId = Number($('ofertasModeloSelect').value);
  if (!modeloId) return;

  try {
    const rows = await fetchJSON(`/agency/dashboard/ofertas?modelo_id=${modeloId}`);
    const tbody = $('tableOfertas').querySelector('tbody');
    tbody.innerHTML = (rows || []).map(o => `
      <tr>
        <td>${escapeHtml(o.nome)}</td>
        <td>${o.desconto_percentual}%</td>
        <td>${money(o.valor_promocional)}</td>
        <td>${o.limite_assinaturas}</td>
        <td>${o.assinaturas_usadas}</td>
        <td>${fmtDateTime(o.data_fim)}</td>
        <td>${o.ativa ? '<span class="badge badge-success">Ativa</span>' : '<span class="badge badge-muted">Encerrada</span>'}</td>
        <td>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:nowrap;white-space:nowrap">
            ${o.ativa ? `<button class="btn btn-primary" style="min-width:90px;padding:8px 14px" onclick="encerrarOfertaAgency(${o.id})">Encerrar</button>` : ''}
            <button class="btn btn-ghost" style="min-width:90px;padding:8px 14px;color:#fff" onclick="excluirOfertaAgency(${o.id})">Excluir</button>
          </div>
        </td>
      </tr>
    `).join('') || emptyRow(8);
  } catch (err) {
    toast('Erro ao carregar ofertas: ' + err.message, 'error');
  }
}

async function salvarNovaOferta(e) {
  e.preventDefault();
  const modeloId = Number($('ofertasModeloSelect').value);
  const form = new FormData(e.target);

  try {
    await postJSON('/agency/dashboard/ofertas', {
      modelo_id: modeloId,
      nome: form.get('nome'),
      limite: form.get('limite'),
      dias: form.get('dias'),
      desconto: form.get('desconto')
    });
    toast('Oferta criada!', 'success');
    $('formNovaOfertaCard').style.display = 'none';
    carregarOfertasAgency();
  } catch (err) {
    toast('Erro: ' + err.message, 'error');
  }
}

async function encerrarOfertaAgency(id) {
  if (!confirm('Encerrar esta oferta?')) return;
  try {
    await putJSON(`/agency/dashboard/ofertas/${id}/encerrar`, {});
    toast('Oferta encerrada!', 'success');
    carregarOfertasAgency();
  } catch (err) {
    toast('Erro: ' + err.message, 'error');
  }
}

async function excluirOfertaAgency(id) {
  if (!confirm('Excluir esta oferta permanentemente?')) return;
  try {
    await deleteJSON(`/agency/dashboard/ofertas/${id}`);
    toast('Oferta excluída!', 'success');
    carregarOfertasAgency();
  } catch (err) {
    toast('Erro: ' + err.message, 'error');
  }
}

// ---------- ASSINATURAS ----------

pageLoaders.assinaturas = async function () {
  await popularSelectModeloSeVazio('assinaturasModeloSelect');
  carregarAssinaturaAgency();
};

async function carregarAssinaturaAgency() {
  const modeloId = Number($('assinaturasModeloSelect').value);
  if (!modeloId) return;

  try {
    const data = await fetchJSON(`/agency/dashboard/assinaturas?modelo_id=${modeloId}`);
    $('assinaturaValorMensal').value = data.valor_mensal;
    $('assinaturaDesconto').value = data.desconto_trimestral || 0;
    $('assinaturaValorTrimestral').value = data.valor_trimestral ? money(data.valor_trimestral) : '—';
    $('assinaturaSalvaMensal').textContent = money(data.valor_mensal) + ' / mês';
    $('assinaturaSalvaTrimestral').textContent = data.valor_trimestral
      ? `Trimestral: ${money(data.valor_trimestral)}` + (Number(data.desconto_trimestral) ? ` (${Number(data.desconto_trimestral)}% de desconto)` : '')
      : '';
  } catch (err) {
    toast('Erro ao carregar assinatura: ' + err.message, 'error');
  }
}

async function salvarAssinaturaAgency(e) {
  e.preventDefault();
  const modeloId = Number($('assinaturasModeloSelect').value);
  const form = new FormData(e.target);

  try {
    await putJSON('/agency/dashboard/assinaturas', {
      modelo_id: modeloId,
      valor_mensal: form.get('valor_mensal'),
      desconto_trimestral: form.get('desconto_trimestral')
    });
    toast('Assinatura atualizada!', 'success');
    carregarAssinaturaAgency();
  } catch (err) {
    toast('Erro: ' + err.message, 'error');
  }
}

// ---------- GALERIA / LIGHTBOX (Feed, Premium, Conteúdos) ----------

// Miniatura de vídeo: para Cloudflare Stream usa a imagem oficial (igual ao perfil da modelo)
function thumbDeVideo(url, thumb) {
  const m = String(url || '').match(/videodelivery\.net\/([^\/?#]+)/);
  if (m) return `https://videodelivery.net/${m[1]}/thumbnails/thumbnail.jpg`;
  return thumb || url;
}

function htmlThumbMidia(url, thumb, isVideo) {
  const thumbSrc = isVideo ? thumbDeVideo(url, thumb) : (url || thumb);
  const playIcon = isVideo
    ? `<div class="play-icon-overlay"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></div>`
    : '';
  return `
    <div class="grid-media-thumb-wrap" onclick="abrirLightboxMidia('${url}', '${isVideo ? 'video' : 'imagem'}')">
      <img src="${thumbSrc}">
      ${playIcon}
    </div>
  `;
}

function abrirLightboxMidia(url, tipo) {
  const isStreamPlayer = /iframe\.videodelivery\.net|cloudflarestream\.com/.test(url);
  $('lightboxMidiaCorpo').innerHTML = tipo === 'video'
    ? (isStreamPlayer
        ? `<iframe src="${url}" style="width:100%;height:100%;border:0;" allow="autoplay; fullscreen" allowfullscreen></iframe>`
        : `<video src="${url}" controls autoplay></video>`)
    : `<img src="${url}">`;
  openModal('modalLightboxMidia');
}

// ---------- FEED ----------

pageLoaders.feed = async function () {
  await popularSelectModeloSeVazio('feedModeloSelect');
  carregarFeedAgency();
};

async function carregarFeedAgency() {
  const modeloId = Number($('feedModeloSelect').value);
  if (!modeloId) return;

  try {
    const rows = await fetchJSON(`/agency/dashboard/feed?modelo_id=${modeloId}`);
    $('feedTotalMidias').textContent = (rows || []).length + ' mídias';
    $('gridFeed').innerHTML = (rows || []).map(c => {
      const isVideo = c.tipo === 'video';
      const src = isVideo ? thumbDeVideo(c.url, c.thumbnail_url) : (c.url || c.thumbnail_url);
      return `
        <div class="feed-thumb" onclick="abrirLightboxMidia('${c.url}', '${isVideo ? 'video' : 'imagem'}')">
          <img src="${src}" loading="lazy" onerror="this.style.visibility='hidden'">
          ${isVideo ? '<span class="feed-video-icon">▶</span>' : ''}
          <button class="feed-del" title="Excluir" onclick="event.stopPropagation();excluirFeedAgency(${c.id})">✕</button>
        </div>`;
    }).join('') || '<p style="grid-column:1/-1;text-align:center;color:var(--text-muted);font-size:13px;">Sem posts ainda</p>';
  } catch (err) {
    toast('Erro ao carregar feed: ' + err.message, 'error');
  }
}

// Seleção de ficheiros (botão bonito + arrastar e soltar + pré-visualização)
function renderSelecao(input, box, btn) {
  const files = Array.from(input.files || []);
  btn.disabled = !files.length;
  btn.textContent = files.length ? `Publicar ${files.length} ficheiro${files.length > 1 ? 's' : ''}` : 'Publicar';
  const MAX = 8;
  box.innerHTML = files.slice(0, MAX).map(f => {
    const u = URL.createObjectURL(f);
    return `<div class="sel-item">${f.type.startsWith('video') ? `<video src="${u}" muted></video>` : `<img src="${u}">`}</div>`;
  }).join('') + (files.length > MAX ? `<div class="sel-more">+${files.length - MAX}</div>` : '');
}

function atualizarSelecaoFeed() {
  renderSelecao($('feedFileInput'), $('feedSelPreview'), $('btnPublicarFeed'));
}

function atualizarSelecaoPremium() {
  renderSelecao($('premiumFileInput'), $('premiumSelPreview'), $('btnPublicarPremium'));
}

function atualizarSelecaoConteudo() {
  renderSelecao($('conteudoFileInput'), $('conteudoSelPreview'), $('btnPublicarConteudo'));
}

function ligarDropArea(inputId, dropId, aoMudar) {
  const input = $(inputId), drop = $(dropId);
  if (!input || !drop) return;
  input.addEventListener('change', aoMudar);
  ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('drag'); }));
  drop.addEventListener('drop', e => {
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
      input.files = e.dataTransfer.files;
      aoMudar();
    }
  });
}

document.addEventListener('DOMContentLoaded', () => {
  ligarDropArea('feedFileInput', 'feedDrop', atualizarSelecaoFeed);
  ligarDropArea('premiumFileInput', 'premiumDrop', atualizarSelecaoPremium);
  ligarDropArea('conteudoFileInput', 'conteudoDrop', atualizarSelecaoConteudo);
});

async function salvarNovoFeed(e) {
  e.preventDefault();
  const modeloId = Number($('feedModeloSelect').value);
  if (!$('feedFileInput').files.length) { toast('Escolha pelo menos um ficheiro', 'error'); return; }
  const form = new FormData(e.target);
  form.set('modelo_id', modeloId);

  const btn = $('btnPublicarFeed');
  btn.disabled = true;
  btn.textContent = 'Enviando...';
  try {
    const res = await authFetch('/agency/dashboard/feed', { method: 'POST', body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.erro || `HTTP ${res.status}`);
    toast('Publicado no feed!', 'success');
    e.target.reset();
    atualizarSelecaoFeed();
    carregarFeedAgency();
  } catch (err) {
    toast('Erro: ' + err.message, 'error');
    atualizarSelecaoFeed();
  }
}

async function excluirFeedAgency(id) {
  if (!confirm('Excluir este post do feed?')) return;
  try {
    await deleteJSON(`/agency/dashboard/feed/${id}`);
    toast('Post excluído!', 'success');
    carregarFeedAgency();
  } catch (err) {
    toast('Erro: ' + err.message, 'error');
  }
}

// ---------- PREMIUM ----------

pageLoaders.premium = async function () {
  await popularSelectModeloSeVazio('premiumModeloSelect');
  carregarPremiumAgency();
};

const _agpMidias = {};
const _agpIdx = {};

function tempoAtrasAg(d) {
  const diff = Math.floor((Date.now() - new Date(d).getTime()) / 1000);
  if (!isFinite(diff) || diff < 0) return '';
  if (diff < 3600) return `${Math.max(1, Math.floor(diff / 60))} min atrás`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} h atrás`;
  return `${Math.floor(diff / 86400)} d atrás`;
}

function ehVideoMidia(m) {
  return m.tipo === 'video' || /\.(mp4|webm|mov)(\?|$)|videodelivery\.net/i.test(m.url || '');
}

function moverSlidePremium(postId, delta) {
  const lista = _agpMidias[postId] || [];
  if (!lista.length) return;
  const idx = Math.max(0, Math.min((_agpIdx[postId] || 0) + delta, lista.length - 1));
  _agpIdx[postId] = idx;
  const card = document.querySelector(`.agp-card[data-post="${postId}"]`);
  card.querySelector('.agp-track').style.transform = `translateX(-${idx * 100}%)`;
  card.querySelectorAll('.agp-dot').forEach((d, i) => d.classList.toggle('active', i === idx));
}

function abrirSlidePremium(postId) {
  const m = (_agpMidias[postId] || [])[_agpIdx[postId] || 0];
  if (m) abrirLightboxMidia(m.url, ehVideoMidia(m) ? 'video' : 'imagem');
}

async function carregarPremiumAgency() {
  const modeloId = Number($('premiumModeloSelect').value);
  if (!modeloId) return;

  try {
    const rows = await fetchJSON(`/agency/dashboard/premium?modelo_id=${modeloId}`);
    $('premiumTotalPosts').textContent = (rows || []).length + ' postagens';

    $('gridPremium').innerHTML = (rows || []).map(p => {
      const midias = (p.midias && p.midias.length) ? p.midias : [{ url: p.url, thumb_url: p.thumb_url, tipo: p.tipo }];
      _agpMidias[p.id] = midias;
      _agpIdx[p.id] = 0;
      const nome = escapeHtml(p.modelo_nome || 'Modelo');
      const avatar = p.modelo_avatar || '/assets/avatar.png';
      const slides = midias.map(m => {
        const video = ehVideoMidia(m);
        const src = video ? thumbDeVideo(m.url, m.thumb_url) : (m.thumb_url || m.url);
        return `<div class="agp-slide"><img src="${src}" loading="lazy" onerror="this.style.visibility='hidden'">${video ? '<span class="agp-play">▶</span>' : ''}</div>`;
      }).join('');
      const nav = midias.length > 1 ? `
        <button class="agp-arrow prev" type="button" onclick="event.stopPropagation();moverSlidePremium(${p.id}, -1)">‹</button>
        <button class="agp-arrow next" type="button" onclick="event.stopPropagation();moverSlidePremium(${p.id}, 1)">›</button>
        <div class="agp-dots">${midias.map((_, i) => `<span class="agp-dot ${i === 0 ? 'active' : ''}"></span>`).join('')}</div>` : '';
      return `
        <article class="agp-card" data-post="${p.id}">
          <div class="agp-header">
            <img class="agp-avatar" src="${avatar}" onerror="this.src='/assets/avatar.png'">
            <div class="agp-user">
              <span class="agp-name">${nome}</span>
              <span class="agp-tempo">${p.created_at ? tempoAtrasAg(p.created_at) : ''}</span>
            </div>
            <button class="feed-del agp-del" title="Excluir post" onclick="excluirPremiumAgency(${p.id})">✕</button>
          </div>
          <div class="agp-media" onclick="abrirSlidePremium(${p.id})">
            <div class="agp-track">${slides}</div>
            ${nav}
          </div>
          <div class="agp-info">
            <p class="agp-desc"><strong>${nome}:</strong> ${escapeHtml(p.descricao || '')}</p>
            <div class="agp-footer"><span class="agp-preco">${money(p.preco)}</span></div>
            <div class="ps-caixa" id="agpsocial-${p.id}"></div>
          </div>
        </article>`;
    }).join('') || '<p style="text-align:center;color:var(--text-muted);font-size:13px;">Nenhum post premium.</p>';

    (rows || []).forEach(p => montarSocialPremium(p.id, modeloId, p.modelo_nome));
  } catch (err) {
    toast('Erro ao carregar premium: ' + err.message, 'error');
  }
}

// ---------- Reações e comentários dos VIPs (a agência age como a modelo) ----------
const PS_EMOJI = { coracao: '❤️', fogo: '🔥', joia: '👍' };
const PS_ERROS = {
  contato_proibido: 'Não é permitido incluir links, e-mails, @usuários ou telefones.',
  texto_invalido: 'Texto inválido (máx. 500 caracteres).',
  muitas_tentativas: 'Muitas tentativas. Aguarde um minuto.',
  sem_acesso: 'Sem acesso a este comentário.'
};

function psEl(tag, classe, texto) {
  const e = document.createElement(tag);
  if (classe) e.className = classe;
  if (texto !== undefined) e.textContent = texto;
  return e;
}

async function psApi(caminho, modeloId, method = 'GET', body) {
  try {
    const res = await fetch(`/api/agency-premium-social/${caminho}?modelo_id=${modeloId}`, {
      method,
      headers: {
        Authorization: 'Bearer ' + localStorage.getItem('token_agency'),
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, data };
  } catch {
    return { ok: false, data: {} };
  }
}

function montarSocialPremium(postId, modeloId, modeloNome) {
  const caixa = $('agpsocial-' + postId);
  if (!caixa) return;

  const botao = (classe, texto, acao) => {
    const b = psEl('button', classe, texto);
    b.type = 'button';
    b.addEventListener('click', async () => { b.disabled = true; try { await acao(); } finally { b.disabled = false; } });
    return b;
  };

  async function enviar(caminho, method, body) {
    const r = await psApi(caminho, modeloId, method, body);
    if (!r.ok) { toast(PS_ERROS[r.data.error] || 'Erro ao salvar', 'error'); return false; }
    await carregar();
    return true;
  }

  function formulario(valor, rotulo, aoEnviar, aoCancelar) {
    const form = psEl('form', 'ps-form');
    const campo = psEl('textarea');
    campo.maxLength = 500; campo.rows = 1; campo.value = valor; campo.placeholder = 'Escreva aqui...';
    const ok = psEl('button', 'ps-enviar', rotulo);
    form.append(campo, ok);
    if (aoCancelar) form.append(botao('ps-link', 'Cancelar', aoCancelar));
    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (!campo.value.trim() || ok.disabled) return;
      ok.disabled = true;
      await aoEnviar(campo.value);
      ok.disabled = false;
    });
    return form;
  }

  function comentario(c) {
    const item = psEl('div', c.parent_id ? 'ps-comentario ps-resposta' : 'ps-comentario');
    const autor = c.autor === 'modelo' ? (modeloNome || 'Modelo') : c.nome;
    const linha = psEl('p');
    linha.append(psEl('strong', '', autor + ': '), document.createTextNode(c.texto));
    if (c.editado_em) linha.append(psEl('small', '', ' (editado)'));

    const acoes = psEl('div', 'ps-acoes');
    const abrirForm = form => { item.querySelector('.ps-form')?.remove(); item.append(form); form.querySelector('textarea').focus(); };

    if (c.autor === 'cliente') {
      acoes.append(botao('ps-link', 'Responder', () =>
        abrirForm(formulario('', 'Enviar', t => enviar(postId + '/comentarios', 'POST', { texto: t, parent_id: c.id }), carregar))));
    }
    if (c.autor === 'modelo') {
      acoes.append(botao('ps-link', 'Editar', () =>
        abrirForm(formulario(c.texto, 'Salvar', t => enviar('comentarios/' + c.id, 'PUT', { texto: t }), carregar))));
    }
    acoes.append(botao('ps-link', 'Excluir', async () => {
      if (confirm('Excluir este comentário?')) await enviar('comentarios/' + c.id, 'DELETE');
    }));

    item.append(linha, acoes);
    return item;
  }

  function desenhar(estado) {
    caixa.textContent = '';
    const reacoes = psEl('div', 'ps-reacoes');
    Object.entries(PS_EMOJI).forEach(([tipo, emoji]) => {
      const nomes = (estado.reacoes || []).filter(r => r.tipo === tipo).map(r => r.nome);
      const b = botao('ps-reacao', emoji + ' ' + nomes.length, () => { if (nomes.length) alert(emoji + ' ' + nomes.join(', ')); });
      b.title = nomes.join(', ');
      reacoes.append(b);
    });
    caixa.append(reacoes);

    const comentarios = estado.comentarios || [];
    comentarios.filter(c => !c.parent_id).forEach(c => {
      caixa.append(comentario(c));
      comentarios.filter(r => Number(r.parent_id) === Number(c.id)).forEach(r => caixa.append(comentario(r)));
    });
    if (!comentarios.length) caixa.append(psEl('small', 'ps-nota', 'Ainda sem comentários dos VIPs.'));
    caixa.append(psEl('small', 'ps-nota', 'Respostas e exclusões aparecem como feitas pela modelo.'));
  }

  async function carregar() {
    const r = await psApi(String(postId), modeloId);
    if (r.ok) desenhar(r.data); else caixa.textContent = '';
  }

  carregar();
}

async function salvarNovoPremium(e) {
  e.preventDefault();
  const modeloId = Number($('premiumModeloSelect').value);
  if (!$('premiumFileInput').files.length) { toast('Escolha pelo menos um ficheiro', 'error'); return; }
  const form = new FormData(e.target);
  form.set('modelo_id', modeloId);

  const btn = $('btnPublicarPremium');
  btn.disabled = true;
  btn.textContent = 'Enviando...';
  try {
    const res = await authFetch('/agency/dashboard/premium', { method: 'POST', body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.erro || `HTTP ${res.status}`);
    toast('Publicado no premium!', 'success');
    e.target.reset();
    atualizarSelecaoPremium();
    carregarPremiumAgency();
  } catch (err) {
    toast('Erro: ' + err.message, 'error');
    atualizarSelecaoPremium();
  }
}

async function excluirPremiumAgency(id) {
  if (!confirm('Excluir este post premium?')) return;
  try {
    await deleteJSON(`/agency/dashboard/premium/${id}`);
    toast('Post excluído!', 'success');
    carregarPremiumAgency();
  } catch (err) {
    toast('Erro: ' + err.message, 'error');
  }
}

// ---------- CONTEÚDOS (VENDA) ----------

pageLoaders.conteudos = async function () {
  await popularSelectModeloSeVazio('conteudosModeloSelect');
  carregarConteudosAgency();
};

async function carregarConteudosAgency() {
  const modeloId = Number($('conteudosModeloSelect').value);
  if (!modeloId) return;

  try {
    const rows = await fetchJSON(`/agency/dashboard/conteudos?modelo_id=${modeloId}`);
    $('gridConteudos').innerHTML = (rows || []).map(c => `
      <div class="grid-media-item">
        ${htmlThumbMidia(c.url, c.thumbnail_url, c.tipo === 'video')}
        <div class="grid-media-footer">
          <span>${fmtDate(c.criado_em)}</span>
          <button onclick="excluirConteudoAgency(${c.id})">Excluir</button>
        </div>
      </div>
    `).join('') || '<p style="color:var(--text-muted);font-size:13px;">Nenhum conteúdo cadastrado.</p>';
  } catch (err) {
    toast('Erro ao carregar conteúdos: ' + err.message, 'error');
  }
}

async function salvarNovoConteudo(e) {
  e.preventDefault();
  const modeloId = Number($('conteudosModeloSelect').value);
  if (!$('conteudoFileInput').files.length) { toast('Escolha pelo menos um ficheiro', 'error'); return; }
  const form = new FormData(e.target);
  form.set('modelo_id', modeloId);

  const btn = $('btnPublicarConteudo');
  btn.disabled = true;
  btn.textContent = 'Enviando...';
  try {
    const res = await authFetch('/agency/dashboard/conteudos', { method: 'POST', body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.erro || `HTTP ${res.status}`);
    toast('Conteúdo publicado!', 'success');
    e.target.reset();
    atualizarSelecaoConteudo();
    carregarConteudosAgency();
  } catch (err) {
    toast('Erro: ' + err.message, 'error');
    atualizarSelecaoConteudo();
  }
}

async function excluirConteudoAgency(id) {
  if (!confirm('Excluir este conteúdo?')) return;
  try {
    await deleteJSON(`/agency/dashboard/conteudos/${id}`);
    toast('Conteúdo excluído!', 'success');
    carregarConteudosAgency();
  } catch (err) {
    toast('Erro: ' + err.message, 'error');
  }
}

// ---------- LINKS ----------

pageLoaders.links = async function () {
  await popularSelectModeloSeVazio('linksModeloSelect');
  carregarLinksAgency();
};

function copiarLinkAgency(inputId) {
  const input = $(inputId);
  navigator.clipboard.writeText(input.value).then(() => toast('Copiado!', 'success'));
}

function carregarLinksAgency() {
  const modeloId = Number($('linksModeloSelect').value);
  if (!modeloId) return;

  const base = `https://bio.mypagess.workers.dev/?id=${modeloId}`;
  $('linkInstagramAgency').value = `${base}&src=instagram`;
  $('linkTiktokAgency').value = `${base}&src=tiktok`;
  $('linkDiretoAgency').value = base;
}

// ---------- AVATAR E CAPA ----------

pageLoaders['avatar-capa'] = async function () {
  await popularSelectModeloSeVazio('avatarCapaModeloSelect');
  carregarAvatarCapaAgency();
  iniciarCapaEditorAgency();
};

let _capaEditorIniciado = false;
function iniciarCapaEditorAgency() {
  if (_capaEditorIniciado) return;
  _capaEditorIniciado = true;

  const btnCapa = $('btnCapaAgency');
  const inputCapa = $('inputCapaAgency');
  const imgCapa = $('previewCapaAgency');

  btnCapa?.addEventListener('click', () => inputCapa.click());
  imgCapa?.addEventListener('click', () => inputCapa.click());

  inputCapa?.addEventListener('change', async () => {
    const file = inputCapa.files[0];
    if (!file) return;
    inputCapa.value = '';

    const blob = await openCapaEditor(file);
    if (!blob) return;

    const modeloId = Number($('avatarCapaModeloSelect').value);
    const fd = new FormData();
    fd.append('capa', blob, 'capa.jpg');
    fd.set('modelo_id', modeloId);

    try {
      const res = await authFetch('/agency/dashboard/capa', { method: 'POST', body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.erro || `HTTP ${res.status}`);
      toast('Capa atualizada!', 'success');
      imgCapa.src = data.capa + '?t=' + Date.now();
    } catch (err) {
      toast('Erro: ' + err.message, 'error');
    }
  });
}

async function carregarAvatarCapaAgency() {
  const modeloId = Number($('avatarCapaModeloSelect').value);
  if ($('inputAvatarAgency')) {
    $('inputAvatarAgency').value = '';
    $('btnSalvarAvatar').disabled = true;
    $('avatarHint').textContent = 'Clique no avatar para escolher uma nova foto';
  }
  if (!modeloId) return;

  try {
    const data = await fetchJSON(`/agency/dashboard/perfil?modelo_id=${modeloId}`);
    $('previewAvatarAgency').src = data.avatar || '/assets/avatar.png';
    $('previewCapaAgency').src = (data.capa || '/assets/capa.png') + '?t=' + Date.now();
  } catch (err) {
    toast('Erro ao carregar avatar/capa: ' + err.message, 'error');
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const input = $('inputAvatarAgency');
  if (!input) return;
  input.addEventListener('change', () => {
    const f = input.files[0];
    $('btnSalvarAvatar').disabled = !f;
    if (f) {
      $('previewAvatarAgency').src = URL.createObjectURL(f);
      $('avatarHint').textContent = 'Nova foto escolhida — clique em "Salvar Avatar" para confirmar';
    }
  });
});

async function salvarAvatarAgency(e) {
  e.preventDefault();
  const modeloId = Number($('avatarCapaModeloSelect').value);
  if (!$('inputAvatarAgency').files.length) { toast('Escolha uma foto primeiro', 'error'); return; }
  const form = new FormData(e.target);
  form.set('modelo_id', modeloId);

  const btn = $('btnSalvarAvatar');
  btn.disabled = true;
  btn.textContent = 'Salvando...';
  try {
    const res = await authFetch('/agency/dashboard/avatar', { method: 'POST', body: form });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.erro || `HTTP ${res.status}`);
    toast('Avatar atualizado!', 'success');
    $('previewAvatarAgency').src = data.avatar + '?t=' + Date.now();
    e.target.reset();
    $('avatarHint').textContent = 'Clique no avatar para escolher uma nova foto';
  } catch (err) {
    toast('Erro: ' + err.message, 'error');
    carregarAvatarCapaAgency();
  } finally {
    btn.textContent = 'Salvar Avatar';
    btn.disabled = true;
  }
}

// ---------- BIO E PERFIL ----------

pageLoaders['bio-perfil'] = async function () {
  await popularSelectModeloSeVazio('perfilModeloSelect');
  carregarPerfilAgency();
};

async function carregarPerfilAgency() {
  const modeloId = Number($('perfilModeloSelect').value);
  if (!modeloId) return;

  try {
    const data = await fetchJSON(`/agency/dashboard/perfil?modelo_id=${modeloId}`);
    const form = $('formPerfilAgency');
    form.nome_exibicao.value = data.nome_exibicao || '';
    form.local.value = data.local || '';
    form.bio.value = data.bio || '';
    form.classificacao_conteudo.value = data.classificacao_conteudo || '';
    form.instagram.value = data.instagram || '';
    form.tiktok.value = data.tiktok || '';
  } catch (err) {
    toast('Erro ao carregar perfil: ' + err.message, 'error');
  }
}

async function salvarPerfilAgency(e) {
  e.preventDefault();
  const modeloId = Number($('perfilModeloSelect').value);
  const form = new FormData(e.target);

  try {
    await putJSON('/agency/dashboard/perfil', {
      modelo_id: modeloId,
      nome_exibicao: form.get('nome_exibicao'),
      local: form.get('local'),
      bio: form.get('bio'),
      classificacao_conteudo: form.get('classificacao_conteudo') || null,
      instagram: form.get('instagram'),
      tiktok: form.get('tiktok')
    });
    toast('Perfil atualizado!', 'success');
  } catch (err) {
    toast('Erro: ' + err.message, 'error');
  }
}

// ========== FORMULÁRIOS CHAT ==========

pageLoaders["formularios-chat"] = function () {
  carregarChatForms();
};

async function carregarChatForms() {
  const loading = $("loadingChatForms");
  const table   = $("tableChatForms");
  try {
    loading.style.display = "block";
    table.style.display   = "none";

    const rows = await fetchJSON("/agency/dashboard/chat-forms");

    const tbody = table.querySelector("tbody");
    tbody.innerHTML = rows.map(r => {
      const link = `${location.origin}/formulario-chat.html?modelo=${r.id}`;
      const estado = r.preenchido
        ? `<span class="badge-preenchido">✅ Preenchido</span>`
        : `<span class="badge-vazio">⏳ Pendente</span>`;
      const data = r.preenchido_em ? new Date(r.preenchido_em).toLocaleDateString("pt-BR") : "—";

      return `<tr>
        <td>${r.id}</td>
        <td><strong>${r.nome}</strong></td>
        <td>${estado}</td>
        <td>${data}</td>
        <td style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="btn btn-sm btn-ghost" onclick="copiarLinkForm('${link}', this)">📋 Copiar link</button>
          ${r.preenchido
            ? `<a class="btn btn-sm btn-primary" href="/formulario-chat-ver.html?modelo=${r.id}" target="_blank" rel="noopener noreferrer">👁 Ver</a>`
            : ""}
        </td>
      </tr>`;
    }).join("") || `<tr><td colspan="5" style="text-align:center;color:#888;">Nenhuma modelo encontrada</td></tr>`;

    loading.style.display = "none";
    table.style.display   = "table";
  } catch (err) {
    loading.textContent = "Erro ao carregar formulários.";
    console.error(err);
  }
}

function copiarLinkForm(link, btn) {
  navigator.clipboard.writeText(link).then(() => {
    const orig = btn.textContent;
    btn.textContent = "✅ Copiado!";
    setTimeout(() => { btn.textContent = orig; }, 2000);
  });
}

const LABELS_FORM = {
  nome: "Nome",
  apelido: "Apelido",
  data_nascimento: "Data de nascimento",
  signo: "Signo",
  estado_civil: "Estado civil",
  filhos: "Filhos",
  cidade_estado: "Cidade / Estado",
  mora_atualmente: "Mora atualmente",
  mora_sozinha: "Mora sozinha?",
  estuda: "Estuda?",
  trabalha_alem: "Trabalha além da Velvet?",
  numero_calcado: "Número do calçado",
  personalidade_5_palavras: "Personalidade em 5 palavras",
  timida_extrovertida: "Tímida ou extrovertida?",
  estilo_personalidade: "Estilo de personalidade",
  ciumenta: "Ciumenta?",
  caseira_sair: "Caseira ou gosta de sair?",
  praia_piscina: "Praia ou piscina?",
  campo_cidade: "Campo ou cidade?",
  frio_calor: "Frio ou calor?",
  manha_noite: "Matutina ou noturna?",
  maior_sonho: "Maior sonho",
  hobbies: "Hobbies",
  esportes_favoritos: "Esportes favoritos",
  musica_favorita: "Música favorita",
  artistas_favoritos: "Artistas favoritos",
  filmes_favoritos: "Filmes favoritos",
  series_favoritas: "Séries favoritas",
  livros_favoritos: "Livros favoritos",
  jogos_favoritos: "Jogos favoritos",
  cor_favorita: "Cor favorita",
  estacao_favorita: "Estação favorita",
  marca_roupa: "Marca de roupa favorita",
  comida_favorita: "Comida favorita",
  sobremesa_favorita: "Sobremesa favorita",
  bebida_favorita: "Bebida favorita",
  bebida_alcoolica: "Bebida alcoólica",
  fast_food: "Fast food favorito",
  doce_salgado: "Doce ou salgado?",
  cafe_cha: "Café ou chá?",
  cozinha: "Cozinha?",
  melhor_viagem: "Melhor viagem",
  proximo_destino: "Próximo destino dos sonhos",
  pais_conhecer: "País que gostaria de conhecer",
  lugar_nao_moraria: "Lugar onde nunca moraria",
  tem_animais: "Tem animais?",
  nome_animais: "Nome dos animais",
  animal_favorito: "Animal favorito",
  alergia_animal: "Alergia a animais?",
  atividade_fisica: "Atividade física",
  assiste_futebol: "Assiste futebol?",
  time_favorito: "Time favorito",
  gosta_videogames: "Gosta de videogames?",
  assiste_anime: "Assiste anime?",
  assiste_streamers: "Assiste streamers?",
  redes_sociais: "Redes sociais",
  cor_cabelo: "Cor natural do cabelo",
  usa_extensoes: "Usa extensões?",
  tatuagens: "Tatuagens",
  piercings: "Piercings",
  altura: "Altura",
  peso: "Peso",
  preferencia_tratamento: "Como trata os fãs",
  apelidos: "Apelidos com fãs",
  apelidos_custom: "Apelidos personalizados",
  conversa_nao_gosta: "Conversa que não gosta",
  assuntos_proibidos: "Assuntos proibidos",
  mentiras_manter: "Mentiras a manter",
  palavras_nao_gosta: "Palavras que não gosta",
  promessas_nao_fazer: "Promessas a nunca fazer",
  faria_personalizados: "Faria conteúdos personalizados?",
  conteudo_favorito: "Conteúdo que mais gosta de produzir",
  como_escrever: "Como escrever pelo chat",
  nivel_intimidade: "Nível de intimidade",
  chamar_pelo_nome: "Chamar pelo nome?",
  girias: "Gírias",
  perguntas_frequentes: "Perguntas frequentes dos fãs",
  curiosidades: "Curiosidades",
  informacao_importante: "Informação importante"
};

const SECOES_FORM = [
  { titulo: "👤 Informações Pessoais", campos: ["nome","apelido","data_nascimento","signo","estado_civil","filhos","cidade_estado","mora_atualmente","mora_sozinha","estuda","trabalha_alem","numero_calcado"] },
  { titulo: "💜 Personalidade", campos: ["personalidade_5_palavras","timida_extrovertida","estilo_personalidade","ciumenta","caseira_sair","praia_piscina","campo_cidade","frio_calor","manha_noite","maior_sonho"] },
  { titulo: "🎵 Gostos Pessoais", campos: ["hobbies","esportes_favoritos","musica_favorita","artistas_favoritos","filmes_favoritos","series_favoritas","livros_favoritos","jogos_favoritos","cor_favorita","estacao_favorita","marca_roupa"] },
  { titulo: "🍔 Comida", campos: ["comida_favorita","sobremesa_favorita","bebida_favorita","bebida_alcoolica","fast_food","doce_salgado","cafe_cha","cozinha"] },
  { titulo: "✈️ Viagens", campos: ["melhor_viagem","proximo_destino","pais_conhecer","lugar_nao_moraria"] },
  { titulo: "🐶 Animais", campos: ["tem_animais","nome_animais","animal_favorito","alergia_animal"] },
  { titulo: "🎮 Lifestyle", campos: ["atividade_fisica","assiste_futebol","time_favorito","gosta_videogames","assiste_anime","assiste_streamers","redes_sociais"] },
  { titulo: "💄 Aparência", campos: ["cor_cabelo","usa_extensoes","tatuagens","piercings","altura","peso"] },
  { titulo: "❤️ Relacionamento com Fãs", campos: ["preferencia_tratamento","apelidos","apelidos_custom","conversa_nao_gosta"] },
  { titulo: "🚫 Limites", campos: ["assuntos_proibidos","mentiras_manter","palavras_nao_gosta","promessas_nao_fazer"] },
  { titulo: "💎 Conteúdo", campos: ["faria_personalizados","conteudo_favorito"] },
  { titulo: "💬 Estilo do Chat", campos: ["como_escrever","nivel_intimidade","chamar_pelo_nome","girias"] },
  { titulo: "📝 Observações", campos: ["perguntas_frequentes","curiosidades","informacao_importante"] }
];

async function verFormularioChat(modeloId, nomeModelo) {
  try {
    const data = await fetchJSON(`/agency/dashboard/chat-form/${modeloId}`);
    const r = data.form?.respostas || {};

    $("modalFormChatTitulo").textContent = `Formulário — ${nomeModelo}`;

    const html = SECOES_FORM.map(sec => {
      const linhas = sec.campos.map(campo => {
        const val = r[campo];
        const valorTexto = Array.isArray(val)
          ? (val.length ? val.join(", ") : "")
          : (val || "");
        return `<div class="form-chat-row">
          <span class="form-chat-label">${LABELS_FORM[campo] || campo}</span>
          <span class="form-chat-valor">${valorTexto}</span>
        </div>`;
      }).join("");

      return `<div class="form-chat-section">
        <h4>${sec.titulo}</h4>
        ${linhas}
      </div>`;
    }).join("");

    $("modalFormChatConteudo").innerHTML = html;
    $("overlayFormChat").classList.remove("hidden");
    $("modalFormChat").classList.remove("hidden");
  } catch (err) {
    toast("Erro ao carregar formulário: " + err.message, "error");
  }
}

function fecharModalFormChat() {
  $("overlayFormChat").classList.add("hidden");
  $("modalFormChat").classList.add("hidden");
}

// ========== INIT ==========

document.addEventListener('DOMContentLoaded', () => {
  if (!token) {
    window.location.href = '/agency/login';
    return;
  }

  document.getElementById('inputPercentualAgencia')?.addEventListener('input', atualizarSoma);
  document.getElementById('inputPercentualModelo')?.addEventListener('input', atualizarSoma);

  pageLoaders.overview();
});
