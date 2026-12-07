#!/usr/bin/env node
// Pendientes de un repo en GitHub Issues.
//
// Comandos (desde la carpeta del repo; usa la CLI `gh`, que tiene que estar logueada):
//   pendientes preparar [--limpiar]   crea o actualiza las etiquetas estándar en el repo. Con
//                                     --limpiar borra las etiquetas que trae GitHub por defecto y que
//                                     ningún issue ni PR usa.
//   pendientes ver [--hoy | --dia AAAA-MM-DD]   resumen de lo abierto, por prioridad, con el avance de
//                                     cada módulo (sus sub-issues). Con --hoy o --dia, sólo lo que se
//                                     abrió y se cerró ese día.
//
// Un repo "usa el sistema" si tiene las etiquetas `modulo` y `go-live`: así se distingue de un repo
// que usa los issues de otra forma (por ejemplo, el de un equipo).

import { execFileSync } from 'node:child_process';

// Las etiquetas estándar: tipo, prioridad y tres marcas. El área va en el título del issue.
const ETIQUETAS = [
  ['modulo', '5319e7', 'Panel o módulo nuevo entero; se hace por tramos (sub-issues)'],
  ['funcion', '0e8a16', 'Funcionalidad nueva dentro de algo que ya existe'],
  ['mejora', '1d76db', 'Ajuste a algo que ya funciona'],
  ['bug', 'd73a4a', 'Algo que anda mal'],
  ['deuda', 'fbca04', 'Deuda técnica: funciona, pero quedó provisorio o mejorable por dentro'],
  ['alta', 'b60205', 'Prioridad alta'],
  ['media', 'e99695', 'Prioridad media'],
  ['baja', 'c5def5', 'Prioridad baja'],
  ['go-live', '006b75', 'Tiene que estar hecho antes de la salida a producción'],
  ['etapa-2', 'bfd4f2', 'Va después de la primera salida a producción'],
  ['cliente', 'f9d0c4', 'Espera algo del cliente (una respuesta, datos, fotos)'],
];
const POR_DEFECTO_DE_GITHUB = ['documentation', 'duplicate', 'enhancement', 'good first issue', 'help wanted', 'invalid', 'question', 'wontfix', 'accessibility'];

const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();

function repoActual() {
  try {
    return JSON.parse(gh('repo', 'view', '--json', 'owner,name'));
  } catch {
    console.log('No se pudo identificar el repo de GitHub de esta carpeta (¿es un repo con remoto en GitHub y `gh` está logueado?).');
    process.exit(1);
  }
}

function etiquetasDelRepo() {
  return JSON.parse(gh('label', 'list', '--limit', '200', '--json', 'name')).map((e) => e.name);
}

// ---------------------------------------------------------------------------------------------

function preparar(limpiar) {
  repoActual();
  for (const [nombre, color, descripcion] of ETIQUETAS) {
    gh('label', 'create', nombre, '--color', color, '--description', descripcion, '--force');
    console.log(`  etiqueta: ${nombre}`);
  }
  if (limpiar) {
    const existentes = etiquetasDelRepo();
    for (const nombre of POR_DEFECTO_DE_GITHUB.filter((n) => existentes.includes(n))) {
      const usada = JSON.parse(gh('search', 'issues', '--label', nombre, '--repo', JSON.parse(gh('repo', 'view', '--json', 'nameWithOwner')).nameWithOwner, '--limit', '1', '--json', 'number')).length;
      if (usada) {
        console.log(`  queda: ${nombre} (la usa algún issue o PR)`);
        continue;
      }
      gh('label', 'delete', nombre, '--yes');
      console.log(`  borrada: ${nombre}`);
    }
  }
  console.log('Listo: el repo usa el sistema de pendientes.');
}

// ---------------------------------------------------------------------------------------------

// Trae issues con GraphQL (incluye el avance de sus sub-issues y su issue padre), página por página.
function traerIssues(owner, name, estados, desde) {
  const issues = [];
  let cursor = null;
  for (;;) {
    const consulta = `query($owner:String!,$name:String!,$cursor:String${desde ? ',$desde:DateTime' : ''}){
      repository(owner:$owner,name:$name){
        issues(first:100, after:$cursor, states:[${estados}], orderBy:{field:CREATED_AT,direction:ASC}${desde ? ', filterBy:{since:$desde}' : ''}){
          pageInfo{hasNextPage endCursor}
          nodes{ number title state createdAt closedAt stateReason
            labels(first:20){nodes{name}}
            parent{number}
            subIssuesSummary{total completed}
            subIssues(first:50){nodes{number title state}} } } } }`;
    const args = ['api', 'graphql', '-f', `query=${consulta}`, '-F', `owner=${owner}`, '-F', `name=${name}`];
    if (cursor) args.push('-F', `cursor=${cursor}`);
    if (desde) args.push('-F', `desde=${desde}`);
    const pagina = JSON.parse(gh(...args)).data.repository.issues;
    issues.push(...pagina.nodes.map((i) => ({ ...i, etiquetas: i.labels.nodes.map((l) => l.name) })));
    if (!pagina.pageInfo.hasNextPage) return issues;
    cursor = pagina.pageInfo.endCursor;
  }
}

const linea = (i) => `  #${i.number} ${i.title}`;
const tiene = (i, e) => i.etiquetas.includes(e);
const tipoDe = (i) => ['modulo', 'funcion', 'mejora', 'bug', 'deuda'].find((t) => tiene(i, t)) || '';

// dia: null (todo lo abierto) o 'AAAA-MM-DD' (lo que se abrió y se cerró ese día; --hoy es hoy).
function ver(dia) {
  const { owner, name } = repoActual();
  const etiquetas = etiquetasDelRepo();
  if (!etiquetas.includes('modulo') || !etiquetas.includes('go-live')) {
    console.log('Este repo no usa el sistema de pendientes (faltan las etiquetas estándar). Para empezar: pendientes preparar');
    return;
  }

  if (dia) {
    // El día va de las 0:00 locales de ese día a las 0:00 del siguiente (las fechas de GitHub son UTC).
    const [anio, mes, numero] = dia.split('-').map(Number);
    const desde = new Date(anio, mes - 1, numero).toISOString();
    const hasta = new Date(anio, mes - 1, numero + 1).toISOString();
    const enElDia = (fecha) => Boolean(fecha) && fecha >= desde && fecha < hasta;
    const cuando = dia === new Date().toLocaleDateString('sv-SE') ? 'hoy' : `el ${dia}`;
    // filterBy.since trae los issues actualizados desde ese momento: incluye los abiertos o cerrados ese día.
    const issues = traerIssues(owner.login, name, 'OPEN,CLOSED', desde);
    const abiertos = issues.filter((i) => enElDia(i.createdAt));
    const cerrados = issues.filter((i) => enElDia(i.closedAt));
    console.log(`Pendientes de ${owner.login}/${name}: ${cuando}\n`);
    console.log(`Abiertos ${cuando} (${abiertos.length}):`);
    for (const i of abiertos) console.log(`${linea(i)}  [${i.etiquetas.join(', ')}]`);
    console.log(`\nCerrados ${cuando} (${cerrados.length}):`);
    for (const i of cerrados) console.log(`${linea(i)}${i.stateReason === 'NOT_PLANNED' ? '  (no se hace)' : ''}`);
    return;
  }

  const issues = traerIssues(owner.login, name, 'OPEN');
  // Los tramos se muestran dentro de su módulo, no sueltos.
  const sueltos = issues.filter((i) => !i.parent);
  const seccion = (titulo, lista, formato = linea) => {
    if (!lista.length) return;
    console.log(`\n${titulo} (${lista.length})`);
    for (const i of lista) console.log(formato(i));
  };
  const etapa1 = sueltos.filter((i) => !tiene(i, 'etapa-2'));
  const conTipo = (i) => `${linea(i)}${tipoDe(i) ? `  [${tipoDe(i)}]` : ''}`;

  console.log(`Pendientes de ${owner.login}/${name} (${issues.length} abiertos)`);
  seccion('Prioridad alta', etapa1.filter((i) => tiene(i, 'alta')), conTipo);
  seccion(
    'Módulos (roadmap)',
    etapa1.filter((i) => tiene(i, 'modulo')),
    (i) => {
      const s = i.subIssuesSummary;
      const siguiente = i.subIssues.nodes.find((t) => t.state === 'OPEN');
      return `${linea(i)}${s.total ? `  (${s.completed}/${s.total} tramos${siguiente ? `; sigue #${siguiente.number}` : ''})` : ''}`;
    },
  );
  seccion('Prioridad media', etapa1.filter((i) => tiene(i, 'media')), conTipo);
  seccion('Prioridad baja', etapa1.filter((i) => tiene(i, 'baja')), conTipo);
  seccion('Go-live', etapa1.filter((i) => tiene(i, 'go-live')));
  seccion(
    'Esperando al cliente (sin prioridad)',
    etapa1.filter((i) => tiene(i, 'cliente') && !['alta', 'media', 'baja', 'modulo', 'go-live'].some((e) => tiene(i, e))),
  );
  seccion('Sin clasificar', etapa1.filter((i) => !['alta', 'media', 'baja', 'modulo', 'go-live', 'cliente'].some((e) => tiene(i, e))), conTipo);
  const etapa2 = sueltos.filter((i) => tiene(i, 'etapa-2'));
  if (etapa2.length) console.log(`\nEtapa 2: ${etapa2.length} issues (no se listan; filtrá por la etiqueta etapa-2).`);
}

// ---------------------------------------------------------------------------------------------

const [, , comando, ...resto] = process.argv;
try {
  if (comando === 'preparar') preparar(resto.includes('--limpiar'));
  else if (comando === 'ver') {
    const i = resto.indexOf('--dia');
    const dia = i >= 0 ? resto[i + 1] : resto.includes('--hoy') ? new Date().toLocaleDateString('sv-SE') : null;
    if (dia !== null && !/^\d{4}-\d{2}-\d{2}$/.test(dia || '')) throw new Error('--dia lleva una fecha AAAA-MM-DD.');
    ver(dia);
  } else console.log('Uso: pendientes preparar [--limpiar] | pendientes ver [--hoy | --dia AAAA-MM-DD]');
} catch (error) {
  console.error(String(error.stderr || error.message || error).trim());
  process.exit(1);
}
