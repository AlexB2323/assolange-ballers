/*
 * ASSOLANGE BALLERS — versão 12: ranking selecionado copiável pelo administrador para WhatsApp.
 * Configuração em firebase.js; regras para copiar em firestore.rules.
 * O navegador NÃO determina permissões: o Firestore valida cada gravação.
 */
import * as cloud from './firebase.js?v=8';

const SEED_PLAYERS = {
  lucas:   { nome: 'Lucas “Lukinha” Martins', imagem: 'lucas.png' },
  rafael:  { nome: 'Rafael Torres', imagem: 'rafael.png' },
  caio:    { nome: 'Caio Andrade', imagem: 'caio.png' },
  bruno:   { nome: 'Bruno Reis', imagem: 'bruno.png' },
  matheus: { nome: 'Matheus Silva', imagem: 'matheus.png' },
  diego:   { nome: 'Diego Paixão', imagem: 'diego.png' },
  enzo:    { nome: 'Enzo Carvalho', imagem: 'enzo.png' },
  thiago:  { nome: 'Thiago Nunes', imagem: 'thiago.png' },
  joao:    { nome: 'João Pedro', imagem: 'joao.png' },
  samuel:  { nome: 'Samuel Costa', imagem: 'samuel.png' }
};

// Estes números vêm da arte original e SÓ aparecem antes do primeiro jogo salvo.
const EXAMPLE_RANKINGS = [
  { id: 'pontos', titulo: 'Maiores pontuadores', descricao: 'PONTOS POR JOGO (PPJ)', unidade: 'PPJ', icone: 'ico-ball', jogadores: [['lucas',24.8],['rafael',22.1],['caio',18.6],['bruno',16.4],['matheus',13.9]] },
  { id: 'assistencias', titulo: 'Assistências', descricao: 'ASSISTÊNCIAS POR JOGO (APJ)', unidade: 'APJ', icone: 'ico-shoe', jogadores: [['diego',8.7],['lucas',6.9],['enzo',5.8],['thiago',5.1],['rafael',4.6]] },
  { id: 'rebotes', titulo: 'Rebotes', descricao: 'REBOTES POR JOGO (RPJ)', unidade: 'RPJ', icone: 'ico-hoop', jogadores: [['joao',11.4],['bruno',9.8],['samuel',8.1],['caio',7.6],['matheus',6.9]] }
];

const KEYS = {
  custom: 'assolange_v2_atletas',
  games: 'assolange_v2_partidas',
  draft: 'assolange_v2_partida_aberta',
  admin: 'assolange_v3_admin_local'
};
const mainScroll = document.getElementById('main-scroll');
const homePage = document.getElementById('home-page');
const innerPage = document.getElementById('inner-page');
const overlay = document.getElementById('overlay');
const overlayPanel = document.getElementById('overlay-panel');
const toastEl = document.getElementById('toast');

const icon = id => `<svg aria-hidden="true"><use href="#${id}"></use></svg>`;
const safe = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function readData(key, fallback) {
  try {
    const data = JSON.parse(localStorage.getItem(key));
    return data === null ? fallback : data;
  } catch { return fallback; }
}
function writeData(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch { return false; }
}

let customPlayers = {}; // Banco online: players/<id>
let atletas = { ...SEED_PLAYERS };
let matches = []; // Banco online: matches/<id>
let matchesLoaded = false; // Evita copiar dados antes da primeira leitura do Firestore.
let draft = null; // Banco online: active/current
const initialStats = () => ({ pontos: 0, assistencias: 0, rebotes: 0 });
function newDraft() {
  return { status: 'setup', teamA: [], teamB: [], stats: {}, startedAt: null };
}
function cleanDraft(data) {
  if (!data || !Array.isArray(data.teamA) || !Array.isArray(data.teamB) || !data.stats ||
      !['setup', 'live'].includes(data.status)) return newDraft();
  const used = new Set();
  for (const key of ['teamA', 'teamB']) {
    data[key] = data[key].filter(id => {
      if (!atletas[id] || used.has(id)) return false;
      used.add(id); return true;
    });
  }
  for (const id of used) {
    const s = data.stats[id] || {};
    data.stats[id] = Object.fromEntries(['pontos','assistencias','rebotes'].map(k =>
      [k, Number.isSafeInteger(s[k]) && s[k] >= 0 ? s[k] : 0]));
  }
  if (data.status === 'live' && (!data.teamA.length || !data.teamB.length)) data.status = 'setup';
  return data;
}
draft = cleanDraft(draft);
let adminAuthorized = false; // Validação de admin no Firestore (roles/<UID>).
let canScore = false; // Administrador ou mesário autorizado.
let signedInUser = null;
let cloudLoaded = false;
let activeTeam = 'A';
let screen = 'inicio';
let statsMode = 'media'; // total | media | dia (dia de Fortaleza)
let rosterSearch = '';
// Quem fica desmarcado não participa do sorteio; por padrão todos estão disponíveis.
const drawExcluded = new Set();
const DRAW_MAX_PER_TEAM = 4;
const DRAW_MAX_PLAYERS = DRAW_MAX_PER_TEAM * 2;
let drawMode = 'balanced'; // 'balanced': seleciona até 8 dos candidatos; 'fixed': A fixo com B sorteado de uma lista ilimitada.
let drawSelectionReady = false;
let drawKnownIds = new Set();
let toastTimeout;

// Ordenação correta em português (inclui nomes com acentos).
const nameCollator = new Intl.Collator('pt-BR', {sensitivity: 'base', numeric: true});
const sortedPlayers = () => Object.entries(atletas).sort((a,b) => nameCollator.compare(a[1].nome, b[1].nome));
const searchKey = value => String(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR');

// Os toques são exibidos na hora, sem esperar pela internet.
// Alterações curtas são agrupadas e enviadas em transações sequenciais.
let remoteDraft = newDraft();
let queuedActions = [];
let sendingActions = null;
let sendTimer = null;
let deferredSnapshot = null;
let minRevision = 0;
let workflowBusy = false;
const CHANGE_DELAY_MS = 180;
const revisionOf = item => Number.isSafeInteger(item?.revision) ? item.revision : 0;

function updateSyncIndicator() {
  const indicator = document.getElementById('sync-status');
  if (!indicator) return;
  const pending = !!sendingActions || queuedActions.length > 0;
  indicator.textContent = pending ? 'Sincronizando com o Firebase…' : 'Alterações sincronizadas';
  indicator.classList.toggle('sync-pending', pending);
}

// Aplica uma intenção do usuário, preservando a concorrência entre dispositivos.
function applyDraftAction(current, action) {
  if (action.type === 'pick') {
    if (current.status !== 'setup') return null;
    current.teamA = current.teamA.filter(id => id !== action.id);
    current.teamB = current.teamB.filter(id => id !== action.id);
    if (action.team === 'A') current.teamA.push(action.id);
    else if (action.team === 'B') current.teamB.push(action.id);
    return current;
  }
  if (action.type === 'draw') {
    if (current.status !== 'setup') return null;
    const selected = [...action.teamA, ...action.teamB];
    if (!action.teamA.length || !action.teamB.length ||
        action.teamA.length > DRAW_MAX_PER_TEAM || action.teamB.length > DRAW_MAX_PER_TEAM ||
        new Set(selected).size !== selected.length || selected.some(id => !atletas[id])) return null;
    current.teamA = [...action.teamA];
    current.teamB = [...action.teamB];
    current.stats = {};
    return current;
  }
  if (action.type === 'stat') {
    if (current.status !== 'live' || ![...current.teamA,...current.teamB].includes(action.id)) return null;
    current.stats[action.id] ||= initialStats();
    const previous = Math.max(0, Number(current.stats[action.id][action.stat]) || 0);
    current.stats[action.id][action.stat] = Math.max(0, previous + action.amount);
    return current;
  }
  return null;
}
function applyDraftActions(current, actions) {
  for (const action of actions) if (!applyDraftAction(current, action)) return null;
  return current;
}
function projectLocalDraft() {
  const was = draft.status;
  let projected = structuredClone(remoteDraft);
  const actions = [...(sendingActions?.actions || []), ...queuedActions];
  // Se uma partida foi encerrada por outro dispositivo, descartamos a projeção inválida.
  for (const action of actions) if (!applyDraftAction(projected, action)) break;
  draft = cleanDraft(projected);
  refreshCloudScreen('active', was);
  updateSyncIndicator();
}
function acceptRemoteDraft(data) {
  const version = revisionOf(data);
  if (version < minRevision) return;
  minRevision = version;
  remoteDraft = cleanDraft(structuredClone(data));
  cloudLoaded = true;
  projectLocalDraft();
}
function receiveRemoteDraft(data) {
  if (sendingActions) {
    if (!deferredSnapshot || revisionOf(data) >= revisionOf(deferredSnapshot)) deferredSnapshot = data;
    return;
  }
  acceptRemoteDraft(data);
}
function queueDraftAction(action) {
  queuedActions.push(action);
  projectLocalDraft();
  clearTimeout(sendTimer);
  sendTimer = setTimeout(() => { sendQueuedActions().catch(console.error); }, CHANGE_DELAY_MS);
}
function sendQueuedActions() {
  if (sendingActions) return sendingActions.promise;
  if (!queuedActions.length) return Promise.resolve(true);
  const actions = queuedActions.splice(0);
  const flight = { actions, promise: null };
  sendingActions = flight;
  flight.promise = cloud.changeDraft(current => applyDraftActions(current, actions))
    .then(updated => {
      remoteDraft = cleanDraft(structuredClone(updated));
      minRevision = Math.max(minRevision, revisionOf(updated));
      if (deferredSnapshot && revisionOf(deferredSnapshot) > minRevision) {
        remoteDraft = cleanDraft(structuredClone(deferredSnapshot));
        minRevision = revisionOf(deferredSnapshot);
      }
      deferredSnapshot = null;
      return true;
    })
    .catch(error => {
      if (deferredSnapshot && revisionOf(deferredSnapshot) >= minRevision) {
        remoteDraft = cleanDraft(structuredClone(deferredSnapshot));
        minRevision = revisionOf(deferredSnapshot);
      }
      deferredSnapshot = null;
      queuedActions = []; // Não reenvia automaticamente ações após uma falha definitiva.
      clearTimeout(sendTimer);
      failCloud(error);
      toast('Não foi possível sincronizar. A alteração foi desfeita.');
      return false;
    })
    .finally(() => {
      sendingActions = null;
      projectLocalDraft();
      if (queuedActions.length) {
        clearTimeout(sendTimer);
        sendTimer = setTimeout(() => { sendQueuedActions().catch(console.error); }, CHANGE_DELAY_MS);
      }
    });
  updateSyncIndicator();
  return flight.promise;
}
async function flushPendingChanges() {
  clearTimeout(sendTimer);
  if (sendingActions && !(await sendingActions.promise)) return false;
  while (queuedActions.length) {
    if (!(await sendQueuedActions())) return false;
  }
  return true;
}
function confirmRemoteDraft(data) {
  remoteDraft = cleanDraft(structuredClone(data));
  minRevision = Math.max(minRevision, revisionOf(data));
  projectLocalDraft();
}

const playerName = (id, snapshot) => (atletas[id]?.nome || snapshot?.[id]?.nome || 'Atleta');
const playerImage = (id, snapshot) => {
  // Fotos enviadas pelo administrador podem mudar sem alterar os registros da partida.
  const photo = atletas[id] ? atletas[id].imagem : (snapshot?.[id]?.imagem || '');
  return typeof photo === 'string' ? photo : '';
};
const initials = name => name.trim().split(/\s+/).slice(0,2).map(x => x[0]).join('').toUpperCase();
function avatarMarkup(id, cls = 'player-avatar', snapshot = null) {
  const image = playerImage(id, snapshot);
  const name = playerName(id, snapshot);
  const url = image.startsWith('data:image/jpeg;base64,') || image.startsWith('data:image/png;base64,') || image.startsWith('data:image/webp;base64,')
    ? image : image ? `assets/${encodeURIComponent(image)}` : '';
  return url ? `<img class="${cls}" src="${safe(url)}" alt="" />`
    : `<span class="${cls} avatar-fallback" aria-hidden="true">${safe(initials(name))}</span>`;
}
const shortDateFormatter = new Intl.DateTimeFormat('pt-BR', {dateStyle:'short', timeStyle:'short'});
const longDateFormatter = new Intl.DateTimeFormat('pt-BR', {dateStyle:'long', timeStyle:'short'});
function dateLabel(date, long = false) {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return 'Data desconhecida';
  return (long ? longDateFormatter : shortDateFormatter).format(d);
}
function playerAverageData(games = matches) {
  const output = {};
  games.forEach(match => {
    const ids = new Set([...(match.teamA || []), ...(match.teamB || [])]);
    for (const id of ids) {
      if (!atletas[id]) continue;
      if (!output[id]) output[id] = { jogos: 0, pontos: 0, assistencias: 0, rebotes: 0 };
      output[id].jogos++;
      for (const k of ['pontos','assistencias','rebotes']) {
        output[id][k] += Math.max(0, Number(match.stats?.[id]?.[k]) || 0);
      }
    }
  });
  return output;
}
// Usa a data da FINALIZAÇÃO da partida na zona de Fortaleza para que todos
// os celulares vejam o mesmo ranking diário, independentemente do fuso local.
const rankingCalendar = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Fortaleza', year: 'numeric', month: '2-digit', day: '2-digit'
});
const rankingDayLabel = new Intl.DateTimeFormat('pt-BR', {
  timeZone: 'America/Fortaleza', day: '2-digit', month: '2-digit', year: 'numeric'
});
function rankingDayKey(value) {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return null;
  const fields = Object.fromEntries(rankingCalendar.formatToParts(d).map(part => [part.type, part.value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}
function matchesToday() {
  const today = rankingDayKey(Date.now());
  return matches.filter(game => rankingDayKey(game.finishedAt) === today);
}

// Médias: todos os jogos / jogos do jogador. Totais: somatório histórico.
// Hoje: SOMENTE jogos finalizados hoje; cada linha exibe o total e a média
// das partidas do próprio jogador naquele dia. Ordenação por total decrescente.
function getRankings(mode = 'media') {
  if (mode === 'media' && !matches.length) return EXAMPLE_RANKINGS;
  const groups = mode === 'dia' ? matchesToday() : matches;
  const statsByPlayer = playerAverageData(groups);
  const unitTotal = { pontos:'PTS', assistencias:'AST', rebotes:'REB' };
  const unitMean = { pontos:'PPJ', assistencias:'APJ', rebotes:'RPJ' };
  const totalLabel = { pontos:'PONTOS TOTAIS', assistencias:'ASSISTÊNCIAS TOTAIS', rebotes:'REBOTES TOTAIS' };
  return EXAMPLE_RANKINGS.map(item => {
    const players = Object.entries(statsByPlayer).map(([id, stats]) => [
      id, mode === 'media' ? stats[item.id] / stats.jogos : stats[item.id],
      mode === 'dia' ? stats[item.id] / stats.jogos : undefined
    ]).sort((a,b) => b[1]-a[1] || nameCollator.compare(playerName(a[0]),playerName(b[0])));
    return {
      ...item, mode, jogadores:players,
      unidade:mode==='media' ? unitMean[item.id] : unitTotal[item.id],
      mediaUnidade:unitMean[item.id],
      descricao:mode==='total' ? totalLabel[item.id] : mode==='dia' ? 'TOTAL E MÉDIA POR JOGO DE HOJE' : item.descricao
    };
  });
}
// Gera a mensagem a partir dos MESMOS rankings exibidos na tela. A cópia
// nunca usa os valores ilustrativos da tela inicial nem partidas em aberto.
function rankingMessageForWhatsApp(mode = statsMode) {
  const games = mode === 'dia' ? matchesToday() : matches;
  if (!games.length) return '';
  const names = { total: 'ESTATÍSTICAS TOTAIS', media: 'MÉDIAS POR PARTIDA', dia: 'ESTATÍSTICAS DE HOJE' };
  const headings = { pontos: '🏀 PONTOS', assistencias: '🎯 ASSISTÊNCIAS', rebotes: '💪 REBOTES' };
  const count = `${games.length} partida${games.length === 1 ? '' : 's'} finalizada${games.length === 1 ? '' : 's'}`;
  const heading = `🏀 *ASSOLANGE BALLERS*\n📊 *${names[mode] || names.media}*\n` +
    (mode === 'dia' ? `📅 ${rankingDayLabel.format(new Date())} (Fortaleza) • ${count}` : `📋 ${count}`);
  const fmt = number => Number(number).toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const sections = getRankings(mode).map(ranking => {
    const rows = ranking.jogadores.map(([id,value,average], index) => {
      const name = playerName(id);
      const num = mode === 'media' ? `${fmt(value)} ${ranking.unidade}` :
        `${Math.round(value)} ${ranking.unidade}`;
      const extra = mode === 'dia' ? ` | média ${fmt(average)} ${ranking.mediaUnidade}` : '';
      return `${index + 1}º ${name} — ${num}${extra}`;
    });
    return `*${headings[ranking.id]}*\n${rows.join('\n') || 'Nenhum atleta com registro.'}`;
  });
  return [heading, ...sections].join('\n\n');
}

async function copySelectedRanking() {
  // Segurança de apresentação: mesários/visitantes não recebem o botão.
  // Os dados públicos continuam disponíveis para consulta no aplicativo.
  if (!adminAuthorized) return toast('Somente o administrador pode copiar o ranking.');
  if (!matchesLoaded) return toast('Aguarde o carregamento das partidas do Firebase.');
  const text = rankingMessageForWhatsApp(statsMode);
  if (!text) return toast('Não há partidas finalizadas nesse período para copiar.');
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard indisponível');
    await navigator.clipboard.writeText(text);
    toast('Ranking copiado! Cole no WhatsApp.');
  } catch (error) {
    // Fallback para alguns navegadores mobile sem Clipboard API.
    const temp = document.createElement('textarea');
    temp.value = text;
    temp.setAttribute('readonly', '');
    temp.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(temp);
    temp.focus();
    temp.select();
    let copied = false;
    try { copied = !!document.execCommand?.('copy'); } catch (_) { /* bloqueado */ }
    temp.remove();
    if (copied) return toast('Ranking copiado! Cole no WhatsApp.');
    showOverlay('Copiar ranking', `<p>O navegador não liberou a cópia automática. Selecione e copie este texto:</p>
      <textarea id="ranking-manual-copy" class="ranking-manual-copy" readonly>${safe(text)}</textarea>
      <p>Depois, abra o WhatsApp e cole a mensagem.</p>`);
    const area = document.getElementById('ranking-manual-copy');
    area?.focus();
    area?.select();
  }
}

function rankingCard(ranking, compact = false, maxRows = 5) {
  const isDay = ranking.mode === 'dia';
  const entries = ranking.jogadores.slice(0, maxRows);
  const rows = entries.length ? entries.map(([id, value, average], index) => `
    <button type="button" class="rank-row ${isDay?'day-rank-row':''} ${!matches.length && ranking.id === 'assistencias' && index === 4 ? 'special-rank' : ''}"
      data-player="${safe(id)}" aria-label="Ver perfil de ${safe(playerName(id))}">
      <span class="rank-number">${index + 1}</span>${avatarMarkup(id)}
      <span class="player-name">${safe(playerName(id))}</span>
      ${isDay ? `<span class="player-stat day-stat">
        <span class="day-total"><strong>${Math.round(value)}</strong><small>${ranking.unidade}</small></span>
        <span class="day-mean">Média ${average.toFixed(1)} ${ranking.mediaUnidade}</span>
      </span>` : `<span class="player-stat"><strong>${ranking.mode==='total' ? Math.round(value) : value.toFixed(1)}</strong><small>${ranking.unidade}</small></span>`}
    </button>`).join('') : `<p class="empty-ranking">${isDay ? 'Nenhum jogador participou de uma partida finalizada hoje.' : 'Nenhum atleta disputou partidas ainda.'}</p>`;
  return `<section class="ranking-card" aria-label="Ranking de ${safe(ranking.titulo)}">
    <div class="ranking-header">
      <svg class="ranking-icon" aria-hidden="true"><use href="#${ranking.icone}"></use></svg>
      <div class="ranking-heading"><h2>${safe(ranking.titulo)}</h2><p>${safe(ranking.descricao)}</p></div>
      ${compact ? '' : `<button type="button" class="view-all" data-ranking="${ranking.id}">Ver todos ${icon('ico-chevron')}</button>`}
    </div><div class="rank-rows">${rows}</div></section>`;
}
function updateHomeRankings() {
  document.getElementById('home-rankings').innerHTML = getRankings().map(r => rankingCard(r)).join('');
}
updateHomeRankings();

function setCurrentTab(tab) {
  document.querySelectorAll('.nav-item').forEach(btn => {
    const selected = btn.dataset.tab === tab;
    btn.classList.toggle('active', selected);
    if (selected) btn.setAttribute('aria-current', 'page');
    else btn.removeAttribute('aria-current');
  });
}
function pageHeading(title, back = 'inicio', eyebrow = '') {
  return `<div class="page-top"><button type="button" class="back-button" data-tab="${safe(back)}" aria-label="Voltar">${icon('ico-back')}</button>
    <div>${eyebrow ? `<p class="page-eyebrow">${safe(eyebrow)}</p>` : ''}<h1 class="page-title">${safe(title)}</h1></div></div>`;
}
function navigate(tab, param = null) {
  closeOverlay();
  screen = tab;
  setCurrentTab(['elenco','jogos','estatisticas'].includes(tab) ? tab : 'inicio');
  if (tab === 'inicio') {
    innerPage.hidden = true;
    homePage.hidden = false;
    updateHomeRankings();
    mainScroll.scrollTop = 0;
    return;
  }
  homePage.hidden = true;
  innerPage.hidden = false;
  if (tab === 'elenco') renderRoster();
  else if (tab === 'jogos') renderMatches();
  else if (tab === 'estatisticas') {
    const todaysGames = matchesToday().length;
    const dayText = rankingDayLabel.format(new Date());
    const description = !matchesLoaded ? 'Carregando estatísticas do Firebase…' :
      statsMode === 'dia' ? `Hoje, ${dayText} (Fortaleza): ${todaysGames} partida(s) finalizada(s).` :
      statsMode === 'total' ? `Totais acumulados de ${matches.length} partida(s) finalizada(s).` :
      matches.length ? `Médias reais de ${matches.length} partida(s) registrada(s).` : 'Exemplo da arte inicial. As médias reais serão calculadas após salvar partidas.';
    innerPage.innerHTML = pageHeading('Estatísticas') +
      `<p class="page-description">${description}</p>` +
      `<section class="stats-mode-panel" aria-label="Selecionar tipo de ranking">
        <strong>VISUALIZAR RANKING</strong>
        <div class="stats-mode-switch" role="group" aria-label="Formato das estatísticas">
          ${[['total','Totais'],['media','Médias'],['dia','Hoje']].map(([mode,label])=>`
            <button type="button" data-action="ranking-mode" data-mode="${mode}" class="${statsMode===mode ? 'selected':''}" aria-pressed="${statsMode===mode}">${label}</button>`).join('')}
        </div>
        <p>${statsMode === 'dia' ? 'Mostra apenas quem jogou hoje: total do dia e média por partida do dia. A classificação é pelo total.' :
          statsMode === 'total' ? 'Soma de pontos, assistências e rebotes das partidas finalizadas.' : 'Média de pontos, assistências e rebotes por partida disputada.'}</p>
        ${adminAuthorized ? `<button type="button" class="primary-button stats-copy-button" data-action="copy-selected-ranking"
          ${!matchesLoaded || (statsMode === 'dia' ? !todaysGames : !matches.length) ? 'disabled' : ''}>
          ${icon('ico-copy')} Copiar ranking ${statsMode === 'total' ? 'total' : statsMode === 'dia' ? 'de hoje' : 'de médias'} para WhatsApp
        </button><small class="stats-copy-helper">Disponível somente para administrador • copia os três rankings.</small>` : ''}
      </section>` +
      getRankings(statsMode).map(r => rankingCard(r, true, Infinity)).join('');
  } else if (tab === 'ranking') {
    const ranking = getRankings().find(r => r.id === param);
    if (!ranking) return navigate('inicio');
    innerPage.innerHTML = pageHeading(ranking.titulo) +
      `<p class="page-description">${matches.length ? 'Médias das partidas registradas.' : 'Médias ilustrativas da arte original.'}</p>` + rankingCard(ranking, true, Infinity);
  } else if (tab === 'montar') {
    if (draft.status === 'live') return navigate('partida');
    renderSetup();
  } else if (tab === 'partida') {
    if (draft.status !== 'live') return navigate('montar');
    renderLive();
  } else if (tab === 'detalhe') renderMatchDetail(param);
  else return navigate('inicio');
  mainScroll.scrollTop = 0;
}

function renderRoster() {
  innerPage.innerHTML = pageHeading('Elenco') + `
    <p class="page-description">Jogadores disponíveis para escalar no Time A ou Time B.</p>
    <div class="roster-admin-tools">
      ${adminAuthorized ? `<div class="admin-session-label">${icon('ico-lock')} Administrador online <button type="button" data-action="admin-logout">Sair</button></div>
        <button type="button" class="primary-button" data-action="add-player">+ Cadastrar jogador</button>` :
      `<button type="button" class="secondary-button" data-action="admin-access">${icon('ico-lock')} ${signedInUser ? 'Minha conta / Sair' : 'Acessar como administrador'}</button>`}
    </div>
    <div class="player-grid">${sortedPlayers().map(([id, p]) => `
      <button class="player-tile" type="button" data-player="${safe(id)}">
        ${avatarMarkup(id, 'roster-avatar')}<strong>${safe(p.nome)}</strong><span>${adminAuthorized ? 'Ver perfil / Editar' : 'Ver estatísticas'}</span>
      </button>`).join('')}</div>`;
}
function showOverlay(title, content) {
  overlayPanel.innerHTML = `<div class="overlay-head"><h2>${safe(title)}</h2>
    <button type="button" class="overlay-close" data-action="close-overlay" aria-label="Fechar">${icon('ico-close')}</button></div>${content}`;
  overlay.hidden = false;
  document.body.style.overflow = 'hidden';
  overlayPanel.querySelector('.overlay-close').focus();
}
function closeOverlay() {
  overlay.hidden = true;
  document.body.style.overflow = '';
}
function toast(message) {
  clearTimeout(toastTimeout);
  toastEl.textContent = message;
  toastEl.hidden = false;
  toastTimeout = setTimeout(() => { toastEl.hidden = true; }, 3200);
}
function showProfile(id) {
  const item = atletas[id];
  if (!item) return;
  const total = playerAverageData()[id];
  const entries = total ? [
    ['JOGOS', total.jogos], ['PPJ', (total.pontos / total.jogos).toFixed(1)],
    ['APJ', (total.assistencias / total.jogos).toFixed(1)], ['RPJ', (total.rebotes / total.jogos).toFixed(1)]
  ] : (matches.length ? [] : EXAMPLE_RANKINGS.flatMap(r => r.jogadores.filter(([pid]) => pid === id)
    .map(([, value]) => [r.unidade, value.toFixed(1)])));
  showOverlay('Perfil do atleta', `<div class="profile-top">${avatarMarkup(id,'profile-avatar')}
    <strong>${safe(item.nome)}</strong></div>
    <p>${total ? 'Estatísticas reais das partidas registradas:' : matches.length ? 'Este atleta ainda não participou de partidas registradas.' : 'Médias ilustrativas da imagem inicial (ainda sem partidas registradas):'}</p>
    <div class="profile-stats">${entries.map(([label, val]) => `<div class="profile-stat"><strong>${val}</strong><span>${label}</span></div>`).join('') || '<p>Este atleta ainda não possui estatísticas.</p>'}</div>
    ${adminAuthorized ? `<button type="button" class="primary-button profile-edit" data-edit-player="${safe(id)}">${icon('ico-edit')} Editar nome e foto</button>` : ''}`);
}

// O MESÁRIO usa uma senha visível na interface; por trás o Firebase Authentication
// autentica uma conta compartilhada. A senha NUNCA é embutida no código público.
// O ADMINISTRADOR continua com e-mail e senha, em uma conta separada.
function adminGate(mode = 'scorer') {
  if (!cloud.configured) return showOverlay('Configure o Firebase',
    '<p>Preencha <strong>firebase.js</strong>, crie suas contas no Authentication e configure as Rules conforme o guia.</p>');
  if (signedInUser) return showOverlay('Minha conta', `
    <p>Conectado como <strong>${safe(signedInUser.email || '')}</strong>.</p>
    <p>${adminAuthorized ? 'Você é administrador e pode editar os jogadores.' : canScore ? 'Você é mesário e pode lançar partidas.' : 'Sua conta ainda não recebeu permissão no Firestore. Configure o documento roles/UID.'}</p>
    ${adminAuthorized ? '<button type="button" class="primary-button" data-action="add-player">+ Cadastrar jogador</button><button type="button" class="secondary-button" data-action="import-local">Importar dados locais V3</button>' : ''}
    <button type="button" class="secondary-button" data-action="admin-logout">Sair da conta</button>`);
  if (mode === 'admin') {
    showOverlay('Administrador', `
      <div class="admin-warning">${icon('ico-lock')} <span><strong>Administração protegida</strong><br>Somente sua conta pode editar nomes e fotos, excluir registros e gerenciar atletas.</span></div>
      <form id="admin-login-form" class="new-player-form">
        <label for="admin-email">E-mail do administrador</label>
        <input id="admin-email" name="email" type="email" autocomplete="username" placeholder="seuemail@exemplo.com" required />
        <label for="admin-password">Senha do administrador</label>
        <input id="admin-password" name="senha" type="password" autocomplete="current-password" required placeholder="Sua senha" />
        <button type="submit" class="primary-button">Entrar como administrador</button>
      </form>
      <button type="button" class="secondary-button" data-action="access-scorer">Entrar como mesário (só senha)</button>`);
    document.getElementById('admin-email')?.focus();
    return;
  }
  showOverlay('Acesso do Mesário', `
    <div class="admin-warning">${icon('ico-lock')} <span><strong>Somente a senha</strong><br>Quem tiver a senha poderá montar times, registrar pontos, assistências, rebotes e finalizar partidas. Os demais apenas acompanham.</span></div>
    ${cloud.mesarioConfigured ? '' : '<p class="form-configuration-warning">Antes de entrar, configure <strong>MESARIO_EMAIL</strong> no arquivo <strong>firebase.js</strong>.</p>'}
    <form id="scorer-login-form" class="new-player-form">
      <label for="scorer-password">Senha do mesário</label>
      <input id="scorer-password" name="senha" type="password" autocomplete="current-password" placeholder="Digite a senha da mesa" required />
      <button type="submit" class="primary-button" ${cloud.mesarioConfigured ? '' : 'disabled'}>Entrar e registrar partida</button>
    </form>
    <button type="button" class="secondary-button" data-action="access-admin">Sou administrador</button>`);
  document.getElementById('scorer-password')?.focus();
}
function applyRole(user, role) {
  const wasAdmin = adminAuthorized;
  signedInUser = user;
  adminAuthorized = !!role.admin;
  canScore = !!role.scorer || adminAuthorized;
  if (screen === 'estatisticas' && wasAdmin !== adminAuthorized) {
    const position = mainScroll.scrollTop;
    navigate('estatisticas');
    mainScroll.scrollTop = position;
  }
  if (screen === 'elenco') renderRoster();
  if (screen === 'jogos') renderMatches();
  if (screen === 'partida') renderLive();
  if (screen === 'montar') renderSetup(true);
  if (screen === 'detalhe') navigate('jogos');
}
async function handleScorerLogin(form) {
  const button = form.querySelector('button[type=submit]');
  if (button) { button.disabled = true; button.textContent = 'Entrando…'; }
  try {
    const {user,role} = await cloud.loginScorer(form.elements.senha.value);
    applyRole(user,role);
    closeOverlay();
    toast('Modo mesário liberado! Pode registrar as partidas.');
    if (draft.status === 'live') navigate('partida');
    else navigate('montar');
  } catch (err) { failCloud(err); }
  finally { if (button?.isConnected) { button.disabled = false; button.textContent = 'Entrar e registrar partida'; } }
}
async function handleAdminLogin(form) {
  const button = form.querySelector('button[type="submit"]');
  if (button) { button.disabled = true; button.textContent = 'Entrando…'; }
  try {
    const {user,role} = await cloud.login(form.elements.email.value.trim(), form.elements.senha.value);
    applyRole(user,role);
    closeOverlay();
    toast(role.admin ? 'Administrador conectado!' : role.scorer ? 'Mesário conectado!' : 'Conta sem permissão. Configure roles/UID no Firestore.');
  } catch (err) { failCloud(err); }
  finally { if (button?.isConnected) { button.disabled = false; button.textContent = 'Entrar como administrador'; } }
}
function requireAdmin() {
  if (adminAuthorized) return true;
  adminGate('admin');
  return false;
}
function requireScorer() {
  if (canScore) return true;
  adminGate('scorer');
  return false;
}
async function logoutAdmin() {
  try {
    await cloud.logout();
    applyRole(null,{admin:false,scorer:false});
    closeOverlay();
    navigate('elenco');
    toast('Sessão encerrada.');
  } catch (err) { failCloud(err); }
}
function failCloud(error) {
  console.error('[Assolange/Firebase]', error);
  const code = error?.code || '';
  const message = code.includes('permission-denied') ? 'Ação bloqueada pelas regras do Firebase. Confira roles/UID e Rules.' :
    code.includes('invalid-credential') ? 'E-mail ou senha incorretos.' :
    code.includes('network') || code.includes('unavailable') ? 'Sem conexão com Firebase. Confira a internet.' :
    error?.message || 'Erro ao comunicar com o Firebase.';
  toast(message);
}
function playerEditor(id = null) {
  if (!requireAdmin()) return;
  const edit = id !== null;
  const item = edit ? atletas[id] : null;
  if (edit && !item) return toast('Jogador não encontrado.');
  showOverlay(edit ? 'Editar jogador' : 'Cadastrar jogador', `
    <div class="editor-intro">${edit ? avatarMarkup(id,'editor-avatar') : `<span class="editor-avatar avatar-fallback">+</span>`}
      <div><strong>${edit ? safe(item.nome) : 'Novo atleta'}</strong><small>Foto, nome e perfil do elenco</small></div></div>
    <form id="player-editor-form" class="new-player-form" data-edit-id="${safe(id || '')}">
      <label for="player-edit-name">Nome do jogador</label>
      <input id="player-edit-name" name="nome" maxlength="70" minlength="2" required placeholder="Ex.: Gabriel Souza" value="${edit ? safe(item.nome) : ''}" autocomplete="off" />
      <label for="player-edit-photo">Foto de perfil</label>
      <input id="player-edit-photo" name="foto" type="file" accept="image/jpeg,image/png,image/webp" />
      <p class="image-helper">JPG, PNG ou WebP, até 5 MB. A foto é reduzida e salva no Firestore, visível em todos os celulares.</p>
      <div id="new-photo-preview" class="new-photo-preview" hidden><img id="photo-preview-img" alt="Prévia da nova foto" /><span>Prévia da foto escolhida</span></div>
      ${edit ? `<label class="remove-photo-label"><input type="checkbox" name="removerFoto" /> Remover foto atual</label>` : ''}
      <button type="submit" class="primary-button">${edit ? 'Salvar alterações' : 'Cadastrar jogador'}</button>
    </form>`);
  document.getElementById('player-edit-name').focus();
}
async function imageToSmallDataUrl(file) {
  if (!['image/jpeg','image/png','image/webp'].includes(file.type)) throw new Error('Escolha uma imagem JPG, PNG ou WebP.');
  if (file.size > 5 * 1024 * 1024) throw new Error('A foto deve ter no máximo 5 MB.');
  const blobURL = URL.createObjectURL(file);
  try {
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    canvas.width = 240; canvas.height = 240;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Não foi possível processar a foto.');
    const side = Math.min(bitmap.width,bitmap.height);
    context.drawImage(bitmap, (bitmap.width-side)/2, (bitmap.height-side)/2, side, side, 0,0,240,240);
    bitmap.close();
    return canvas.toDataURL('image/jpeg',.77);
  } finally { URL.revokeObjectURL(blobURL); }
}
async function savePlayerEditor(form) {
  if (!requireAdmin()) return;
  const id = form.dataset.editId;
  const edit = !!id;
  if (edit && !atletas[id]) return toast('Jogador não encontrado.');
  const normalized = form.elements.nome.value.trim().replace(/\s+/g,' ');
  if (normalized.length < 2) return toast('Informe um nome com pelo menos 2 letras.');
  if (Object.entries(atletas).some(([other,p]) => other !== id && p.nome.toLocaleLowerCase('pt-BR') === normalized.toLocaleLowerCase('pt-BR'))) return toast('Este nome já está cadastrado.');
  const file = form.elements.foto.files[0];
  let imagem = edit ? (atletas[id].imagem || '') : '';
  if (edit && form.elements.removerFoto.checked) imagem = '';
  const submitButton = form.querySelector('button[type="submit"]');
  const originalLabel = submitButton?.textContent;
  if (submitButton) { submitButton.disabled = true; submitButton.textContent = 'Salvando no Firebase…'; }
  try { if (file) imagem = await imageToSmallDataUrl(file); }
  catch (err) {
    if (submitButton?.isConnected) { submitButton.disabled = false; submitButton.textContent = originalLabel; }
    return toast(err.message || 'Não foi possível ler a foto.');
  }
  const playerId = edit ? id : `novo_${Date.now()}_${Math.random().toString(36).slice(2,7)}`;
  if (imagem.startsWith('data:') && imagem.length > 245000) {
    if (submitButton?.isConnected) { submitButton.disabled = false; submitButton.textContent = originalLabel; }
    return toast('Foto muito grande; escolha uma imagem menor.');
  }
  try {
    await cloud.savePlayer(playerId, {nome:normalized, imagem});
    closeOverlay();
    navigate('elenco');
    toast(edit ? 'Perfil atualizado para todos os celulares!' : 'Jogador cadastrado no Firebase!');
  } catch (err) { failCloud(err); }
  finally {
    if (submitButton?.isConnected) { submitButton.disabled = false; submitButton.textContent = originalLabel; }
  }
}

// Índice de força POR PARTIDA (não soma histórica):
// PPJ + 2 x APJ + 1,3 x RPJ. Somente partidas finalizadas contam.
// Novatos recebem a média dos jogadores com histórico, em vez de ficarem com força zero.
function balanceStrengths(ids) {
  const history = playerAverageData();
  const known = ids.map(id => {
    const t = history[id];
    return t?.jogos ? (t.pontos + 2 * t.assistencias + 1.3 * t.rebotes) / t.jogos : null;
  }).filter(value => value !== null);
  const groupMean = known.length ? known.reduce((sum,value)=>sum+value,0) / known.length : 10;
  return Object.fromEntries(ids.map(id => {
    const t = history[id];
    if (!t?.jogos) return [id, groupMean];
    const raw = (t.pontos + 2 * t.assistencias + 1.3 * t.rebotes) / t.jogos;
    // Evita superestimar uma pessoa a partir de uma única partida.
    return [id, (raw * t.jogos + groupMean * 2) / (t.jogos + 2)];
  }));
}
function shuffleList(input) {
  const list = [...input];
  for (let i=list.length-1; i>0; i--) {
    const j = Math.floor(Math.random() * (i+1));
    [list[i],list[j]] = [list[j],list[i]];
  }
  return list;
}
// Amostra combinações aleatórias, melhorando trocas sem alterar os tamanhos.
// Seleciona ao acaso entre os melhores resultados: equilibrado, mas não fixo.
function buildBalancedTeams(ids) {
  if (ids.length < 2 || new Set(ids).size !== ids.length) return null;
  const weights = balanceStrengths(ids);
  // Lista de candidatos é ilimitada; a formação sorteada segue com até 4 por lado.
  // Quem não for escolhido permanece elegível em um novo sorteio.
  const slots = Math.min(DRAW_MAX_PLAYERS, ids.length);
  const candidates = [];
  const seen = new Set();
  const rounds = ids.length > DRAW_MAX_PLAYERS
    ? Math.min(900, Math.max(360, ids.length * 22))
    : Math.min(650, Math.max(240, ids.length * 35));
  for (let attempt=0; attempt<rounds; attempt++) {
    const shuffled = shuffleList(ids).slice(0,slots);
    const total = shuffled.reduce((sum,id)=>sum+weights[id],0);
    const sizeA = slots % 2 && Math.random()<.5 ? Math.ceil(slots/2) : Math.floor(slots/2);
    const a = shuffled.slice(0,sizeA), b = shuffled.slice(sizeA);
    let sumA = a.reduce((sum,id)=>sum+weights[id],0);
    let sumB = total-sumA;
    for (let pass=0; pass<5; pass++) {
      let bestGain=.00001, ai=-1, bi=-1, nextA=sumA, nextB=sumB;
      const oldGap=Math.abs(sumA-sumB);
      for (let i=0; i<a.length; i++) for (let j=0; j<b.length; j++) {
        const newA=sumA-weights[a[i]]+weights[b[j]];
        const newB=sumB-weights[b[j]]+weights[a[i]];
        const gain=oldGap-Math.abs(newA-newB);
        if (gain>bestGain) { bestGain=gain; ai=i; bi=j; nextA=newA; nextB=newB; }
      }
      if (ai<0) break;
      [a[ai],b[bi]]=[b[bi],a[ai]];
      sumA=nextA;sumB=nextB;
    }
    const key=[...a].sort().join('|')+'/'+[...b].sort().join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({a,b,gap:Math.abs(sumA-sumB),total});
  }
  if (!candidates.length) return null;
  candidates.sort((x,y)=>x.gap-y.gap);
  // Escolhe aleatoriamente entre os mais equilibrados: não fixa um único quarteto.
  const nearBest=candidates.filter(c=>c.gap<=candidates[0].gap+Math.max(.8,c.total*.035)).slice(0,32);
  const picked=nearBest[Math.floor(Math.random()*nearBest.length)];
  const byName=(x,y)=>nameCollator.compare(playerName(x),playerName(y));
  return {teamA:picked.a.sort(byName),teamB:picked.b.sort(byName),difference:picked.gap};
}
// Modo Time A fixo: seleciona somente quatro candidatos para o Time B,
// entre QUALQUER quantidade de participantes elegíveis. O Time A não muda.
// Distribui as chances entre combinações aleatórias com força aproximada
// de pontos + 2*assistências + 1,3*rebotes por jogo, suavizando novatos.
function drawFixedOpponents(fixedA, candidates) {
  if (fixedA.length !== DRAW_MAX_PER_TEAM || candidates.length < DRAW_MAX_PER_TEAM) return null;
  if (new Set([...fixedA, ...candidates]).size !== fixedA.length + candidates.length) return null;
  if ([...fixedA,...candidates].some(id => !atletas[id])) return null;
  const strengths = balanceStrengths([...fixedA, ...candidates]);
  const target = fixedA.reduce((sum,id) => sum + strengths[id], 0);
  const seen = new Set(), choices = [];
  // Amostragem limitada para continuar fluido em celulares mesmo com elencos grandes.
  const tries = candidates.length === 4 ? 1 : Math.min(1250, Math.max(350, candidates.length * 35));
  for (let attempt = 0; attempt < tries; attempt++) {
    const teamB = shuffleList(candidates).slice(0, DRAW_MAX_PER_TEAM);
    let sum = teamB.reduce((acc,id) => acc + strengths[id], 0);
    // Troca atletas sorteados por outros elegíveis se aproximar do Time A.
    // Como só há 4 vagas, nunca monta time maior que 4.
    for (let pass=0; pass<3 && candidates.length > 4; pass++) {
      let improvement = .00001, index=-1, replacement=null, improvedSum=sum;
      const current = new Set(teamB);
      const oldGap = Math.abs(target-sum);
      for (let i=0;i<teamB.length;i++) {
        for (const id of candidates) {
          if (current.has(id)) continue;
          const newSum = sum - strengths[teamB[i]] + strengths[id];
          const gain = oldGap - Math.abs(target-newSum);
          if (gain > improvement) {
            improvement=gain; index=i; replacement=id; improvedSum=newSum;
          }
        }
      }
      if (index < 0) break;
      teamB[index]=replacement; sum=improvedSum;
    }
    const signature = [...teamB].sort().join('|');
    if (seen.has(signature)) continue;
    seen.add(signature);
    choices.push({teamB, gap:Math.abs(target-sum)});
  }
  if (!choices.length) return null;
  choices.sort((a,b)=>a.gap-b.gap);
  const tolerance = Math.max(.8, target*.055);
  const finalists = choices.filter(c=>c.gap <= choices[0].gap+tolerance).slice(0,35);
  const winner = finalists[Math.floor(Math.random()*finalists.length)];
  const byName=(x,y)=>nameCollator.compare(playerName(x),playerName(y));
  return {teamA:[...fixedA].sort(byName), teamB:[...winner.teamB].sort(byName), difference:winner.gap};
}

// O sorteio forma até 4 atletas de cada lado; a lista de candidatos não tem limite.
// Em elencos maiores, ninguém é pré-marcado: o mesário escolhe quem participa.
function ensureDrawSelection() {
  const ids = sortedPlayers().map(([id]) => id);
  if (!drawSelectionReady) {
    if (ids.length > DRAW_MAX_PLAYERS) ids.forEach(id => drawExcluded.add(id));
    drawSelectionReady = true;
  } else {
    // Atletas cadastrados depois da seleção inicial não entram no sorteio sem confirmação.
    ids.forEach(id => { if (!drawKnownIds.has(id)) drawExcluded.add(id); });
  }
  drawKnownIds = new Set(ids);
  return ids;
}
function drawParticipants() {
  const ids = ensureDrawSelection().filter(id => !drawExcluded.has(id));
  // Os quatro jogadores fixos não disputam vaga contra si mesmos.
  return drawMode === 'fixed' ? ids.filter(id => !draft.teamA.includes(id)) : ids;
}
function switchDrawMode(mode) {
  if (!['balanced','fixed'].includes(mode) || drawMode === mode) return;
  drawMode = mode;
  // Manter todos os participantes já marcados ao alternar entre os modos.
  renderSetup(true);
}
function refreshDrawControls() {
  const ids = drawParticipants();
  const isFixed = drawMode === 'fixed';
  const fixedCount = draft.teamA.length;
  const counter = innerPage.querySelector('#draw-count');
  if (counter) counter.textContent = isFixed
    ? `${ids.length} candidato(s) ao Time B · sem limite`
    : `Candidatos: ${ids.length} · Vagas: ${Math.min(ids.length,DRAW_MAX_PLAYERS)}`;
  const status = innerPage.querySelector('#fixed-draw-progress');
  if (status) status.textContent = `Time A fixo: ${fixedCount}/4 · Candidatos ao Time B: ${ids.length} (mínimo 4)`;
  const drawButton = innerPage.querySelector('[data-action="draw-balanced"]');
  if (drawButton) drawButton.disabled = workflowBusy || !matchesLoaded || !cloudLoaded ||
    (isFixed ? fixedCount !== DRAW_MAX_PER_TEAM || ids.length < DRAW_MAX_PER_TEAM
      : ids.length < 2);
  innerPage.querySelectorAll('[data-draw-participant]').forEach(button => {
    const fixedPlayer = isFixed && draft.teamA.includes(button.dataset.drawParticipant);
    const participating = !fixedPlayer && !drawExcluded.has(button.dataset.drawParticipant);
    button.classList.toggle('included', participating);
    button.classList.toggle('fixed-excluded', fixedPlayer);
    button.disabled = fixedPlayer || workflowBusy;
    button.textContent = fixedPlayer ? 'A' : '✓';
    button.setAttribute('aria-pressed', String(participating));
    button.setAttribute('aria-label', fixedPlayer
      ? `${playerName(button.dataset.drawParticipant)} pertence ao Time A fixo`
      : `${participating?'Retirar':'Incluir'} ${playerName(button.dataset.drawParticipant)} ${participating?'do':'no'} sorteio`);
  });
}
function toggleDrawPlayer(id) {
  if (!atletas[id]) return;
  if (drawMode === 'fixed' && draft.teamA.includes(id)) return toast('Jogador fixo do Time A não concorre ao sorteio do Time B.');
  if (drawExcluded.has(id)) drawExcluded.delete(id);
  else drawExcluded.add(id);
  refreshDrawControls();
}
function setAllDrawPlayers(selected) {
  const ids = ensureDrawSelection();
  if (!selected) {
    ids.forEach(id => drawExcluded.add(id));
  } else if (drawMode === 'fixed') {
    // Sem limite de inscritos: todos exceto os quatro fixos podem concorrer às vagas do B.
    ids.forEach(id => draft.teamA.includes(id) ? drawExcluded.add(id) : drawExcluded.delete(id));
  } else {
    // No sorteio normal também não existe limite de candidatos.
    ids.forEach(id => drawExcluded.delete(id));
  }
  refreshDrawControls();
}
function drawBalanced() {
  if (!requireScorer() || workflowBusy) return;
  if (!cloudLoaded || !matchesLoaded) return toast('Aguarde carregar o histórico do Firebase para equilibrar os times.');
  if (draft.status !== 'setup') return;
  const participants = drawParticipants();
  let teams;
  if (drawMode === 'fixed') {
    if (draft.teamA.length !== DRAW_MAX_PER_TEAM) return toast('Escolha exatamente 4 jogadores para o Time A fixo, usando os botões A.');
    if (participants.length < DRAW_MAX_PER_TEAM) return toast('Marque pelo menos 4 candidatos para o Time B usando ✓.');
    teams = drawFixedOpponents(draft.teamA, participants);
  } else {
    if (participants.length < 2) return toast('Marque pelo menos 2 jogadores no sorteio.');
    teams = buildBalancedTeams(participants);
  }
  if (!teams) return toast('Não foi possível sortear. Confira os participantes.');
  queueDraftAction({type:'draw',teamA:teams.teamA,teamB:teams.teamB});
  toast(drawMode === 'fixed'
    ? `Time A mantido! Sorteados 4 jogadores para o Time B entre ${participants.length} candidatos.`
    : `Times sorteados! ${teams.teamA.length} × ${teams.teamB.length} entre ${participants.length} candidatos.`);
}

function draftTeams() {
  const names = team => draft[team === 'A' ? 'teamA' : 'teamB']
    .map(id => playerName(id)).sort(nameCollator.compare).map(safe);
  return ['A','B'].map(team => `<div class="setup-team team-${team.toLowerCase()}">
    <div class="team-identity"><span class="team-letter">${team}</span><div><strong>TIME ${team}</strong><small>${draft[team === 'A' ? 'teamA':'teamB'].length} jogador(es)</small></div></div>
    <p>${names(team).join(', ') || 'Aguardando jogadores...'}</p></div>`).join('');
}
function renderSetup(preserveScroll = false) {
  const scroll = preserveScroll ? mainScroll.scrollTop : 0;
  innerPage.innerHTML = pageHeading('Montar partida', 'inicio', 'CT ABDIAS FERREIRA') + `
    <div class="match-hero"><img src="assets/quadra-ct-abdias-ferreira.png" alt="" />
      <span class="match-hero-label">NOVA PARTIDA</span><strong>Monte os times</strong>
      <small>Selecione os jogadores que entram em quadra.</small></div>
    <div class="setup-teams">${draftTeams()}</div>
    <section class="balanced-draw-card" aria-label="Sorteio de times equilibrados">
      <div class="draw-header"><span class="draw-icon" aria-hidden="true">🎲</span><div><strong>SORTEAR TIMES EQUILIBRADOS</strong><small>Usa pontos, assistências e rebotes por jogo.</small></div></div>
      <div class="draw-mode-switch" role="group" aria-label="Tipo de sorteio">
        <button type="button" data-action="draw-mode" data-mode="balanced" class="${drawMode === 'balanced' ? 'selected' : ''}" aria-pressed="${drawMode === 'balanced'}">🎲 Normal 4×4</button>
        <button type="button" data-action="draw-mode" data-mode="fixed" class="${drawMode === 'fixed' ? 'selected' : ''}" aria-pressed="${drawMode === 'fixed'}">🔒 Time A fixo</button>
      </div>
      ${drawMode === 'fixed' ? `
        <p><b>1.</b> Escolha exatamente <b>4 jogadores no Time A</b> usando os botões <b>A</b> da lista abaixo.<br>
        <b>2.</b> Marque com <b>✓</b> quantos candidatos quiser para o Time B (sem limite).<br>
        <b>3.</b> Sorteie <b>4 para o Time B</b>, tentando equilibrar as estatísticas com o Time A.</p>
        <p id="fixed-draw-progress" class="fixed-draw-progress" role="status">Time A fixo: ${draft.teamA.length}/4 · Candidatos ao Time B: ${drawParticipants().length} (mínimo 4)</p>` : `
        <p>Marque com <b>✓</b> quantos candidatos quiser. O sorteio seleciona até <b>8 jogadores (4 × 4)</b>, buscando times equilibrados.</p>`}
      <div class="draw-select-tools">
        <button type="button" data-action="draw-all">Marcar todos os candidatos</button>
        <button type="button" data-action="draw-none">Desmarcar</button>
        <span id="draw-count">${drawMode === 'fixed' ? `${drawParticipants().length} candidato(s) · sem limite` : `${drawParticipants().length} candidato(s) · sem limite`}</span>
      </div>
      <button class="primary-button draw-main-button" type="button" data-action="draw-balanced" ${!matchesLoaded || !cloudLoaded ? 'disabled' : ''}>${drawMode === 'fixed' ? '🎲 Sortear 4 para o Time B' : '🎲 Sortear e montar Time A × Time B'}</button>
      <small class="draw-helper">${drawMode === 'fixed' ? 'Os 4 fixos não entram no sorteio. Os não sorteados permanecem disponíveis para tentar novamente.' : 'Sem limite de candidatos; saem até 4 por time. Não sorteados podem concorrer novamente.'}</small>
    </section>
    <div class="section-title-row"><h2>ESCALAR JOGADORES</h2><span>${Object.keys(atletas).length} no elenco</span></div>
    <p class="page-description compact-description">${drawMode === 'fixed' ? 'Use <b>A</b> para escolher os 4 fixos e <b>✓</b> para os candidatos do sorteio (sem limite). Os botões A/B também permitem ajustes manuais.' : 'Use <b>✓</b> para definir os participantes do sorteio e <b>A/B</b> para escolher manualmente.'}</p>
    <label class="search-field"><span aria-hidden="true">⌕</span><input id="roster-search" type="search" autocomplete="off" placeholder="Buscar jogador..." value="${safe(rosterSearch)}" aria-label="Buscar jogador" /></label>
    <div class="selection-list" id="selection-list">${sortedPlayers().map(([id, player]) => {
      const a = draft.teamA.includes(id), b = draft.teamB.includes(id);
      return `<div class="roster-player" data-roster-name="${safe(searchKey(player.nome))}">
        ${avatarMarkup(id, 'select-avatar')}
        <span class="roster-name">${safe(player.nome)}</span>
        <button type="button" class="draw-participant ${drawExcluded.has(id) ? '' : 'included'}" data-draw-participant="${safe(id)}" aria-pressed="${!drawExcluded.has(id)}" aria-label="${drawExcluded.has(id) ? 'Incluir':'Retirar'} ${safe(player.nome)} do sorteio">✓</button>
        <button class="team-pick pick-a ${a ? 'picked' : ''}" data-team-pick="A" data-id="${safe(id)}"
          type="button" aria-label="${a ? 'Remover':'Colocar'} ${safe(player.nome)} ${a ? 'do' : 'no'} Time A" aria-pressed="${a}">A</button>
        <button class="team-pick pick-b ${b ? 'picked' : ''}" data-team-pick="B" data-id="${safe(id)}"
          type="button" aria-label="${b ? 'Remover':'Colocar'} ${safe(player.nome)} ${b ? 'do' : 'no'} Time B" aria-pressed="${b}">B</button>
      </div>`;
    }).join('')}</div>
    <p class="no-search-results" id="no-search-results" hidden>Nenhum jogador encontrado.</p>
    <div class="setup-footer"><p>Time A: <b>${draft.teamA.length}</b> • Time B: <b>${draft.teamB.length}</b></p>
      <p class="sync-status" id="sync-status" role="status" aria-live="polite"></p>
      <button type="button" class="primary-button" data-action="begin-game" ${!draft.teamA.length || !draft.teamB.length ? 'disabled' : ''}>Iniciar partida ${icon('ico-chevron')}</button>
    </div>`;
  mainScroll.scrollTop = scroll;
  filterRoster();
  refreshDrawControls();
  updateSyncIndicator();
}
function refreshSetupSelection() {
  const teamCards = innerPage.querySelector('.setup-teams');
  if (teamCards) teamCards.innerHTML = draftTeams();
  const footer = innerPage.querySelector('.setup-footer');
  if (footer) {
    const summary = footer.querySelector('p:first-child');
    if (summary) summary.innerHTML = `Time A: <b>${draft.teamA.length}</b> • Time B: <b>${draft.teamB.length}</b>`;
    const start = footer.querySelector('[data-action="begin-game"]');
    if (start) start.disabled = workflowBusy || !draft.teamA.length || !draft.teamB.length;
  }
  innerPage.querySelectorAll('.team-pick').forEach(button => {
    const picked = draft[button.dataset.teamPick === 'A' ? 'teamA':'teamB'].includes(button.dataset.id);
    button.classList.toggle('picked', picked);
    button.setAttribute('aria-pressed', String(picked));
    button.disabled = workflowBusy;
    const player = playerName(button.dataset.id);
    button.setAttribute('aria-label', `${picked ? 'Remover' : 'Colocar'} ${player} ${picked ? 'do':'no'} Time ${button.dataset.teamPick}`);
  });
  refreshDrawControls();
  updateSyncIndicator();
}
function filterRoster() {
  const q = searchKey(rosterSearch);
  let visible = 0;
  document.querySelectorAll('#selection-list .roster-player').forEach(el => {
    const found = el.dataset.rosterName.includes(q);
    el.hidden = !found;
    if (found) visible++;
  });
  const note = document.getElementById('no-search-results');
  if (note) note.hidden = visible > 0;
}
function assignPlayer(id, team) {
  if (!requireScorer()) return;
  if (workflowBusy || !cloudLoaded) return toast('Aguarde a sincronização inicial.');
  if (draft.status !== 'setup' || !atletas[id] || !['A','B'].includes(team)) return;
  const alreadyThere = draft[team === 'A' ? 'teamA':'teamB'].includes(id);
  if (drawMode === 'fixed' && team === 'A' && !alreadyThere && draft.teamA.length >= DRAW_MAX_PER_TEAM) {
    return toast('Time A fixo já tem 4 jogadores. Retire um antes de adicionar outro.');
  }
  queueDraftAction({type: 'pick', id, team: alreadyThere ? null : team});
}
async function beginMatch() {
  if (!requireScorer() || workflowBusy) return;
  if (!draft.teamA.length || !draft.teamB.length) return toast('Escolha jogadores nos dois times.');
  workflowBusy = true;
  refreshSetupSelection();
  const button = innerPage.querySelector('[data-action="begin-game"]');
  const original = button?.innerHTML;
  if (button) button.innerHTML = 'Iniciando partida…';
  try {
    if (!(await flushPendingChanges())) return;
    const updated = await cloud.changeDraft(current => {
      if (current.status !== 'setup' || !current.teamA.length || !current.teamB.length) return null;
      current.status = 'live';
      current.startedAt = new Date().toISOString();
      current.stats = Object.fromEntries([...current.teamA,...current.teamB].map(id => [id,initialStats()]));
      return current;
    });
    confirmRemoteDraft(updated);
    activeTeam = 'A';
    navigate('partida');
  } catch (err) { failCloud(err); }
  finally {
    workflowBusy = false;
    if (button?.isConnected) button.innerHTML = original;
    if (screen === 'montar') refreshSetupSelection();
  }
}
const teamIds = (record, team) => record[team === 'A' ? 'teamA':'teamB'] || [];
const teamScore = (record, team) => teamIds(record, team).reduce((acc,id) => acc + (Number(record.stats?.[id]?.pontos) || 0),0);
function scoreboard(record, compact = false) {
  return `<div class="scoreboard ${compact ? 'scoreboard-compact' : ''}">
    <div class="scoreboard-team"><span class="score-team-name">TIME A</span><strong data-live-score="A">${teamScore(record,'A')}</strong><small>${teamIds(record,'A').length} jogadores</small></div>
    <div class="scoreboard-center"><span>VS</span><small>${compact ? 'RESULTADO' : 'PLACAR AO VIVO'}</small></div>
    <div class="scoreboard-team"><span class="score-team-name">TIME B</span><strong data-live-score="B">${teamScore(record,'B')}</strong><small>${teamIds(record,'B').length} jogadores</small></div>
  </div>`;
}
function livePlayerCard(id) {
  const s = draft.stats[id] || initialStats();
  const name = safe(playerName(id));
  const shortRow = (stat, label) => `<div class="court-stat-line">
    <span class="court-stat-label">${label} <b data-live-value="${safe(id)}:${stat}">${s[stat]}</b></span>
    <div class="court-stat-buttons" ${canScore ? '' : 'hidden'}>
      <button class="stat-minus" type="button" data-stat-change="${stat}" data-id="${safe(id)}" data-amount="-1" aria-label="Retirar ${label} de ${name}" ${s[stat]<1?'disabled':''}>−</button>
      <button class="stat-add" type="button" data-stat-change="${stat}" data-id="${safe(id)}" data-amount="1" aria-label="Somar ${label} para ${name}">+1</button>
    </div>
  </div>`;
  return `<article class="court-player" aria-label="Estatísticas de ${name}">
    <div class="court-player-name">${avatarMarkup(id,'court-avatar')}
      <strong title="${name}">${name}</strong>
      <span class="court-player-score" aria-label="Pontos totais"><b data-live-value="${safe(id)}:pontos">${s.pontos}</b> PTS</span>
    </div>
    <div class="court-points-line">
      <span>PTS <b data-live-value="${safe(id)}:pontos">${s.pontos}</b></span>
      <div class="court-points-buttons" ${canScore ? '' : 'hidden'}>
        <button class="stat-minus" type="button" data-stat-change="pontos" data-id="${safe(id)}" data-amount="-1" aria-label="Retirar 1 ponto de ${name}" ${s.pontos<1?'disabled':''}>−</button>
        ${[1,2,3].map(n => `<button class="stat-add" type="button" data-stat-change="pontos" data-id="${safe(id)}" data-amount="${n}" aria-label="Somar ${n} ponto(s) para ${name}">+${n}</button>`).join('')}
      </div>
    </div>
    ${shortRow('assistencias','AST')}
    ${shortRow('rebotes','REB')}
  </article>`;
}
function renderLive() {
  const sortedTeam = team => teamIds(draft,team).slice().sort((x,y)=>nameCollator.compare(playerName(x),playerName(y)));
  innerPage.innerHTML = pageHeading('Partida em andamento','jogos','CT ABDIAS FERREIRA') + `
    <div class="live-ribbon"><span class="live-dot"></span> EM ANDAMENTO <span class="live-date">${dateLabel(draft.startedAt)}</span></div>
    <p class="sync-status" id="sync-status" role="status" aria-live="polite"></p>
    <div class="scoreboard-wrap">${scoreboard(draft)}</div>
    <p class="page-description court-instruction">${canScore ? 'Ambos os times na mesma tela. Toque em +1, +2 ou +3 para pontuar; AST e REB também são contabilizados.' : 'Acompanhe os dois times e o placar ao vivo. Entre como mesário para registrar as jogadas.'}</p>
    <div class="live-court-board" aria-label="Jogadores dos dois times">
      ${['A','B'].map(team=>`<section class="court-team court-team-${team.toLowerCase()}" aria-label="Time ${team}">
        <div class="court-team-head"><strong>TIME ${team}</strong><span>${teamIds(draft,team).length} atletas</span></div>
        <div class="court-team-players">${sortedTeam(team).map(id=>livePlayerCard(id)).join('')}</div>
      </section>`).join('')}
    </div>
    <div class="live-actions">${canScore ? `
      <button type="button" class="primary-button" data-action="finish-game">Finalizar e salvar partida</button>
      <button type="button" class="secondary-button" data-action="edit-teams">Editar escalação</button>` : `
      <button type="button" class="secondary-button" data-action="access-scorer">Entrar como mesário (senha)</button>`}
    </div>`;
  updateSyncIndicator();
}
function refreshLiveCounters() {
  for (const team of ['A','B']) {
    innerPage.querySelectorAll(`[data-live-score="${team}"]`).forEach(el => {
      const value = String(teamScore(draft, team));
      if (el.textContent !== value) el.textContent = value;
    });
  }
  innerPage.querySelectorAll('[data-live-value]').forEach(el => {
    const [id, stat] = el.dataset.liveValue.split(':');
    const value = String(draft.stats[id]?.[stat] || 0);
    if (el.textContent !== value) el.textContent = value;
  });
  innerPage.querySelectorAll('[data-stat-change][data-amount="-1"]').forEach(el => {
    el.disabled = workflowBusy || (draft.stats[el.dataset.id]?.[el.dataset.statChange] || 0) === 0;
  });
  innerPage.querySelectorAll('[data-stat-change][data-amount]:not([data-amount="-1"])').forEach(el => {
    el.disabled = workflowBusy;
  });
  updateSyncIndicator();
}
function changeStat(id, stat, amount) {
  if (!requireScorer() || workflowBusy) return;
  if (!cloudLoaded || draft.status !== 'live') return toast('Aguarde o carregamento da partida.');
  if (!['pontos','assistencias','rebotes'].includes(stat) ||
      ![1,2,3,-1].includes(amount) || (stat !== 'pontos' && ![1,-1].includes(amount))) return;
  if (![...draft.teamA,...draft.teamB].includes(id)) return;
  if (amount < 0 && !(draft.stats[id]?.[stat] > 0)) return;
  queueDraftAction({type:'stat', id, stat, amount});
}
async function editTeams() {
  if (!requireScorer() || draft.status !== 'live') return;
  const anyStat = Object.values(draft.stats).some(s => s.pontos || s.assistencias || s.rebotes);
  if (anyStat) return showOverlay('Editar escalação', `<p>Já existem estatísticas nesta partida. Para evitar misturar os registros dos atletas, a escalação só pode ser alterada antes da primeira jogada.</p>
    <button type="button" class="secondary-button" data-action="close-overlay">Continuar partida</button>`);
  try {
    if (!(await flushPendingChanges())) return;
    const updated = await cloud.changeDraft(current => {
      if (current.status !== 'live' || Object.values(current.stats).some(s=>s.pontos||s.assistencias||s.rebotes)) return null;
      current.status='setup'; current.startedAt=null;
      return current;
    });
    confirmRemoteDraft(updated);
    navigate('montar');
  } catch (err) { failCloud(err); }
}
function confirmFinish() {
  if (!requireScorer() || draft.status !== 'live') return;
  showOverlay('Salvar partida?', `<p>O resultado <strong>Time A ${teamScore(draft,'A')} × ${teamScore(draft,'B')} Time B</strong> e todas as estatísticas serão salvos online no Firebase.</p>
    <button type="button" class="primary-button" data-action="confirm-finish">Salvar resultado</button>
    <button type="button" class="secondary-button" data-action="close-overlay">Voltar à partida</button>`);
}
async function finishMatch() {
  if (!requireScorer() || draft.status !== 'live' || workflowBusy) return;
  workflowBusy = true;
  const button = overlayPanel.querySelector('[data-action="confirm-finish"]');
  if (button) { button.disabled = true; button.textContent = 'Salvando partida no Firebase…'; }
  try {
    if (!(await flushPendingChanges())) return;
    const result = await cloud.completeMatch(current => ({
      id: `partida_${Date.now()}_${Math.random().toString(36).slice(2,7)}`,
      startedAt:current.startedAt,
      finishedAt:new Date().toISOString(),
      teamA:[...current.teamA],teamB:[...current.teamB],
      stats:JSON.parse(JSON.stringify(current.stats)),
      players:Object.fromEntries([...current.teamA,...current.teamB].map(id=>[id,{
        nome:atletas[id]?.nome || 'Atleta',imagem:atletas[id]?.imagem?.startsWith('data:') ? '' : (atletas[id]?.imagem || '')
      }])),
      scoreA:teamScore(current,'A'),scoreB:teamScore(current,'B')
    }));
    if (result?.active) confirmRemoteDraft(result.active);
    rosterSearch='';
    drawExcluded.clear();
    drawSelectionReady = false;
    drawKnownIds.clear();
    closeOverlay();
    navigate('montar');
    toast('Partida salva no Firebase! Times liberados para o próximo jogo.');
  } catch(err) { failCloud(err); }
  finally {
    workflowBusy = false;
    if (button?.isConnected) { button.disabled = false; button.textContent = 'Salvar resultado'; }
  }
}

function renderMatches() {
  innerPage.innerHTML = pageHeading('Jogos') + `
    <p class="page-description">Histórico das partidas disputadas no CT Abdias Ferreira.</p>
    ${draft.status === 'live' ? `<button class="resume-game" type="button" data-tab="partida"><span class="live-dot"></span><strong>Partida em andamento</strong>${icon('ico-chevron')}</button>` : draft.teamA.length || draft.teamB.length ? `<button class="resume-game" type="button" data-tab="montar"><strong>Continuar escalação</strong>${icon('ico-chevron')}</button>` : ''}
    ${canScore ? `<button type="button" class="primary-button start-another" data-action="open-match">+ ${draft.status === 'live' ? 'Retomar partida' : 'Nova partida'}</button>` : `<button type="button" class="secondary-button start-another" data-action="access-scorer">${icon('ico-lock')} Entrar como mesário para registrar partidas</button>`}
    <div class="section-title-row history-header"><h2>PARTIDAS SALVAS</h2><span>${matches.length} jogo(s)</span></div>
    ${matches.length ? `<div class="history-list">${matches.map((game,index) => `
      <button type="button" class="history-card" data-match-id="${safe(game.id)}">
        <div class="history-meta"><span>PARTIDA ${matches.length-index}</span><time>${dateLabel(game.finishedAt)}</time></div>
        <div class="history-scores"><div><small>TIME A</small><strong>${teamScore(game,'A')}</strong></div><b>×</b><div><small>TIME B</small><strong>${teamScore(game,'B')}</strong></div>${icon('ico-chevron')}</div>
        <small class="history-footer">${game.teamA.length + game.teamB.length} atletas • Ver estatísticas</small>
      </button>`).join('')}</div>` : `<div class="empty-box">${icon('ico-calendar')}<h3>Sem partidas salvas</h3><p>Toque na quadra no Início ou em Nova partida para escalar os times e registrar o primeiro resultado.</p></div>`}`;
}
function matchPlayersTable(game, team) {
  const ids = teamIds(game,team);
  return `<section class="match-detail-team"><div class="section-title-row"><h2>TIME ${team}</h2><span>${ids.length} atletas</span></div>
    <div class="match-table-head"><span>JOGADOR</span><span>PTS</span><span>AST</span><span>REB</span></div>
    ${ids.map(id=> { const s = game.stats[id] || initialStats(); return `<div class="match-table-row">
      <div>${avatarMarkup(id,'detail-avatar',game.players)}<span>${safe(playerName(id,game.players))}</span></div>
      <b>${Number(s.pontos) || 0}</b><b>${Number(s.assistencias) || 0}</b><b>${Number(s.rebotes) || 0}</b>
    </div>`; }).join('')}</section>`;
}
function renderMatchDetail(id) {
  const game = matches.find(m => m.id === id);
  if (!game) return navigate('jogos');
  innerPage.innerHTML = pageHeading('Resumo da partida','jogos','CT ABDIAS FERREIRA') + `
    <p class="page-description">Finalizada em ${dateLabel(game.finishedAt,true)}.</p>
    ${scoreboard(game, true)}
    <p class="result-note">${teamScore(game,'A') === teamScore(game,'B') ? 'Partida empatada' : `Vitória do Time ${teamScore(game,'A') > teamScore(game,'B') ? 'A':'B'}`}</p>
    ${matchPlayersTable(game,'A')}${matchPlayersTable(game,'B')}
    ${adminAuthorized ? `<button type="button" class="danger-outline" data-delete-match="${safe(game.id)}">Excluir este registro</button>` : ''}`;
}
function confirmDelete(id) {
  if (!requireAdmin() || !matches.some(game => game.id === id)) return;
  showOverlay('Excluir partida?', `<p>O resultado e todas as estatísticas desta partida serão apagados do histórico deste navegador. Esta ação não pode ser desfeita.</p>
    <button type="button" class="danger-button" data-confirm-delete="${safe(id)}">Excluir definitivamente do Firebase</button>
    <button type="button" class="secondary-button" data-action="close-overlay">Cancelar</button>`);
}
async function deleteMatch(id) {
  if (!requireAdmin()) return;
  try {
    await cloud.removeMatch(id);
    closeOverlay();
    navigate('jogos');
    toast('Partida excluída do Firebase.');
  } catch(err) { failCloud(err); }
}
function importLegacyDialog() {
  if (!requireAdmin()) return;
  const localPlayers = readData(KEYS.custom, {});
  const localMatches = readData(KEYS.games, []);
  const numberPlayers = Object.keys(localPlayers || {}).length;
  const numberMatches = Array.isArray(localMatches) ? localMatches.length : 0;
  showOverlay('Importar dados da versão 3', `<p>Este navegador possui <strong>${numberPlayers} jogador(es) editados/cadastrados</strong> e <strong>${numberMatches} partida(s)</strong> no armazenamento antigo.</p>
    <p>A importação adicionará esses registros ao Firebase. IDs iguais poderão sobrescrever registros existentes; use apenas na primeira migração, depois de fazer backup.</p>
    <button type="button" class="primary-button" data-action="confirm-import" ${!numberPlayers&&!numberMatches?'disabled':''}>Importar para a nuvem</button>
    <button type="button" class="secondary-button" data-action="close-overlay">Cancelar</button>`);
}
async function importLegacy() {
  if (!requireAdmin()) return;
  const localPlayers = readData(KEYS.custom, {});
  const localMatches = readData(KEYS.games, []);
  try {
    const total = await cloud.importLocal(localPlayers && !Array.isArray(localPlayers) ? localPlayers : {}, Array.isArray(localMatches)?localMatches:[]);
    closeOverlay();
    toast(`${total} registro(s) importado(s) da versão 3!`);
  } catch(err) { failCloud(err); }
}
function refreshCloudScreen(source, previousStatus = draft.status) {
  if (screen === 'inicio') {
    if (source !== 'active') updateHomeRankings();
    return;
  }
  if (screen === 'elenco') {
    if (source === 'players' || source === 'auth') renderRoster();
    return;
  }
  if (screen === 'jogos') {
    if (source === 'matches' || source === 'active' || source === 'auth') renderMatches();
    return;
  }
  if (screen === 'montar') {
    if (draft.status !== 'setup') return navigate('partida');
    if (source === 'matches') return refreshDrawControls();
    if (source === 'players' || !innerPage.querySelector('#selection-list')) return renderSetup(true);
    if (source === 'active') return refreshSetupSelection();
    return;
  }
  if (screen === 'partida') {
    if (draft.status !== 'live') return navigate('jogos');
    if (source === 'players' || source === 'auth' || previousStatus !== 'live') return renderLive();
    if (source === 'active') return refreshLiveCounters();
    return;
  }
  if (['estatisticas', 'ranking'].includes(screen) && ['players','matches'].includes(source)) {
    return navigate(screen === 'estatisticas' ? 'estatisticas' : 'inicio');
  }
  if (screen === 'detalhe' && source === 'players') return; // não interrompe a leitura do histórico
}
function startCloudSync() {
  if (!cloud.configured) {
    console.warn('CONFIGURAÇÃO NECESSÁRIA: informe as chaves públicas em firebase.js');
    showOverlay('Falta configurar o Firebase', '<p>Abra o arquivo <strong>firebase.js</strong> e substitua os exemplos pelos valores fornecidos em Configurações do projeto → Seus apps (Web).</p><p>Depois configure as regras e o usuário conforme o LEIA-ME.</p>');
    return;
  }
  cloud.watchUser((user,role) => applyRole(user,role));
  cloud.subscribe({
    players(data) {
      customPlayers=data;
      atletas={...SEED_PLAYERS,...customPlayers};
      remoteDraft=cleanDraft(remoteDraft);
      projectLocalDraft();
      refreshCloudScreen('players');
    },
    matches(data) {
      matches=data.sort((a,b)=>String(b.finishedAt||'').localeCompare(String(a.finishedAt||'')));
      matchesLoaded = true;
      refreshCloudScreen('matches');
    },
    active(data) {
      receiveRemoteDraft(data);
    },
    error(err) { failCloud(err); }
  });
}
// Delegação de eventos: funciona também com as telas criadas dinamicamente.
document.addEventListener('click', event => {
  const clicked = event.target.closest('button, [data-action]');
  if (!clicked) return;
  const d = clicked.dataset;
  if (d.action === 'close-overlay') return closeOverlay();
  if (d.action === 'menu') return showOverlay('Assolange Ballers', `
    <p>Basquete • Disciplina • Comunidade</p>
    <button class="overlay-link" data-tab="inicio">Início</button>
    <button class="overlay-link" data-action="open-match">Nova partida</button>
    <button class="overlay-link" data-tab="elenco">Elenco</button>
    <button class="overlay-link" data-tab="jogos">Jogos / Histórico</button>
    <button class="overlay-link" data-tab="estatisticas">Estatísticas</button>
    <button class="overlay-link" data-action="admin-access">${icon('ico-lock')} ${signedInUser ? 'Minha conta' : 'Entrar como administrador'}</button>`);
  if (d.action === 'notifications') return showOverlay('Notificações', '<p>Nenhuma notificação por enquanto.</p>');
  if (d.action === 'location') return window.open('https://www.google.com/maps/search/?api=1&query=CT%20Abdias%20Ferreira', '_blank', 'noopener,noreferrer');
  if (d.action === 'open-match') return draft.status === 'live' ? navigate('partida') : (canScore ? navigate('montar') : adminGate('scorer'));
  if (d.action === 'admin-access') return adminGate('admin');
  if (d.action === 'access-admin') return adminGate('admin');
  if (d.action === 'access-scorer') return adminGate('scorer');
  if (d.action === 'admin-logout') return logoutAdmin();
  if (d.action === 'copy-selected-ranking') return copySelectedRanking();
  if (d.action === 'add-player') return playerEditor();
  if (d.action === 'import-local') return importLegacyDialog();
  if (d.action === 'confirm-import') return importLegacy();
  if (d.action === 'ranking-mode') {
    if (!['total','media','dia'].includes(d.mode)) return;
    const scroll=mainScroll.scrollTop;
    statsMode=d.mode;
    navigate('estatisticas');
    mainScroll.scrollTop=scroll;
    return;
  }
  if (d.editPlayer) return playerEditor(d.editPlayer);
  if (d.action === 'draw-mode') return switchDrawMode(d.mode);
  if (d.action === 'draw-balanced') return drawBalanced();
  if (d.action === 'draw-all') return setAllDrawPlayers(true);
  if (d.action === 'draw-none') return setAllDrawPlayers(false);
  if (d.drawParticipant) return toggleDrawPlayer(d.drawParticipant);
  if (d.action === 'begin-game') return beginMatch();
  if (d.action === 'edit-teams') return editTeams();
  if (d.action === 'finish-game') return confirmFinish();
  if (d.action === 'confirm-finish') return finishMatch();
  if (d.teamPick) return assignPlayer(d.id,d.teamPick);
  if (d.statChange) return changeStat(d.id,d.statChange,Number(d.amount));
  if (d.matchId) return navigate('detalhe',d.matchId);
  if (d.deleteMatch) return confirmDelete(d.deleteMatch);
  if (d.confirmDelete) return deleteMatch(d.confirmDelete);
  if (d.player) return showProfile(d.player);
  if (d.ranking) return navigate('ranking',d.ranking);
  if (d.tab) return navigate(d.tab);
});
document.addEventListener('input', event => {
  if (event.target.id === 'player-edit-photo') {
    const file = event.target.files[0];
    const preview = document.getElementById('new-photo-preview');
    if (!preview) return;
    if (!file) { preview.hidden = true; return; }
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 5*1024*1024) {
      event.target.value = '';
      preview.hidden = true;
      return toast('Escolha uma foto JPG, PNG ou WebP de até 5 MB.');
    }
    const reader = new FileReader();
    reader.onload = () => { if (document.getElementById('photo-preview-img')) {
      document.getElementById('photo-preview-img').src = reader.result;
      preview.hidden = false;
    }};
    reader.readAsDataURL(file);
  }
  if (event.target.id === 'roster-search') {
    rosterSearch = event.target.value;
    filterRoster();
  }
});
document.addEventListener('submit', event => {
  if (event.target.id === 'scorer-login-form') {
    event.preventDefault();
    handleScorerLogin(event.target);
  }
  if (event.target.id === 'admin-login-form') {
    event.preventDefault();
    handleAdminLogin(event.target);
  }
  if (event.target.id === 'player-editor-form') {
    event.preventDefault();
    savePlayerEditor(event.target);
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !overlay.hidden) closeOverlay();
});

// Ao voltar ao aplicativo depois da virada do dia, renova a estatística diária.
let lastRankingDay = rankingDayKey(Date.now());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  const currentDay=rankingDayKey(Date.now());
  if (currentDay !== lastRankingDay) {
    lastRankingDay=currentDay;
    if (screen === 'estatisticas' && statsMode === 'dia') navigate('estatisticas');
  }
});

// Começa os ouvintes em tempo real após registrar todos os eventos.
startCloudSync();
