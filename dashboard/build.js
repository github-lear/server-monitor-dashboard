/**
 * 数据聚合脚本 — 读取 .dat 源文件, 输出 data.json
 * 用法: node build.js
 */
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.resolve(__dirname, '..');

// ── 读取 TSV ──
function readTSV(file) {
  const raw = fs.readFileSync(path.join(DATA_DIR, file), 'utf-8').trim();
  const lines = raw.split(/\r?\n/);
  const headers = lines[0].split('\t');
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split('\t');
    const r = {};
    headers.forEach((h, j) => r[h] = cols[j]);
    rows.push(r);
  }
  return rows;
}

const pad = (n) => String(n).padStart(2, '0');
function ymd(ms) {
  const d = new Date(Number(ms));
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ── 加载 ──
console.log('加载数据...');
const hostData  = readTSV('host_detail.dat');
const modData   = readTSV('mod_detail.dat');
const diskData  = readTSV('disk_tsar.dat');
const prefData  = readTSV('pref_tsar.dat');
console.log(`  host: ${hostData.length}, mod: ${modData.length}, disk: ${diskData.length}, pref: ${prefData.length}`);

// ── mod 字典 ──
const modDict = {};
modData.forEach(r => { modDict[r.mod] = { desc: r.desc, unit: r.unit, tag: r.tag, type: r.type }; });

// ── 聚合函数: (hostid, mod, ymd) → { sum, count, min, max } ──
function aggregate(rows) {
  const map = {};
  rows.forEach(r => {
    const ts = Number(r.ts);
    const day = ymd(ts);
    const key = `${r.hostid}|${r.mod}|${day}`;
    if (!map[key]) {
      map[key] = {
        hostid: r.hostid, mod: r.mod, ymd: day,
        mod_desc: (modDict[r.mod] || {}).desc || '',
        mod_unit: (modDict[r.mod] || {}).unit || '',
        tag: (modDict[r.mod] || {}).tag || '',
        sum: 0, count: 0, min: Infinity, max: -Infinity,
      };
    }
    const v = parseFloat(r.value);
    const m = map[key];
    m.sum += v; m.count++;
    if (v < m.min) m.min = v;
    if (v > m.max) m.max = v;
  });
  // 整理输出
  return Object.values(map).map(m => ({
    hostid: m.hostid, mod: m.mod, ymd: m.ymd,
    mod_desc: m.mod_desc, mod_unit: m.mod_unit, tag: m.tag,
    avg: +(m.sum / m.count).toFixed(4),
    min: +m.min.toFixed(4),
    max: +m.max.toFixed(4),
    count: m.count,
  }));
}

// ── 集群聚合: (mod, ymd) → 跨主机汇总 ──
function clusterAgg(dailyRows) {
  const map = {};
  dailyRows.forEach(r => {
    const key = `${r.mod}|${r.ymd}`;
    if (!map[key]) {
      map[key] = {
        mod: r.mod, ymd: r.ymd,
        mod_desc: r.mod_desc, mod_unit: r.mod_unit, tag: r.tag,
        hostSet: new Set(),
        avgSum: 0, hostCount: 0,
        clusterMin: Infinity, clusterMax: -Infinity,
      };
    }
    const m = map[key];
    m.hostSet.add(r.hostid);
    m.avgSum += r.avg;
    m.hostCount++;
    if (r.min < m.clusterMin) m.clusterMin = r.min;
    if (r.max > m.clusterMax) m.clusterMax = r.max;
  });
  return Object.values(map).map(m => ({
    mod: m.mod, ymd: m.ymd,
    mod_desc: m.mod_desc, mod_unit: m.mod_unit, tag: m.tag,
    host_count: m.hostSet.size,
    cluster_avg: +(m.avgSum / m.hostCount).toFixed(4),
    cluster_min: +m.clusterMin.toFixed(4),
    cluster_max: +m.clusterMax.toFixed(4),
  })).sort((a, b) => a.ymd.localeCompare(b.ymd) || a.mod.localeCompare(b.mod));
}

// ── 主机概要: 全时段平均 ──
function hostSummary(dailyRows) {
  const map = {};
  dailyRows.forEach(r => {
    const key = `${r.hostid}|${r.mod}`;
    if (!map[key]) {
      map[key] = { hostid: r.hostid, mod: r.mod, mod_desc: r.mod_desc, mod_unit: r.mod_unit, tag: r.tag, sum: 0, count: 0 };
    }
    map[key].sum += r.avg;
    map[key].count++;
  });
  return Object.values(map).map(m => ({
    hostid: m.hostid, mod: m.mod, mod_desc: m.mod_desc, mod_unit: m.mod_unit, tag: m.tag,
    overall_avg: +(m.sum / m.count).toFixed(4),
  }));
}

// ── 执行 ──
console.log('聚合 disk 数据...');
const diskDaily = aggregate(diskData);
const diskCluster = clusterAgg(diskDaily);
const diskHostSummary = hostSummary(diskDaily);

console.log('聚合 pref 数据...');
const prefDaily = aggregate(prefData);
const prefCluster = clusterAgg(prefDaily);
const prefHostSummary = hostSummary(prefDaily);

// ── 统计卡片数据 ──
const allDiskTs = diskData.map(r => Number(r.ts));
const allPrefTs = prefData.map(r => Number(r.ts));

const diskUtilRows = diskCluster.filter(r => r.tag === 'disk_util_percent');
const avgDiskUtil = diskUtilRows.length > 0
  ? +(diskUtilRows.reduce((s, r) => s + r.cluster_avg, 0) / diskUtilRows.length).toFixed(2)
  : 0;
const peakDiskUtil = diskUtilRows.length > 0
  ? +Math.max(...diskUtilRows.map(r => r.cluster_max)).toFixed(2)
  : 0;

const cpuUsageRows = prefCluster.filter(r => r.mod === 'cpu_usage');
const avgCpu = cpuUsageRows.length > 0
  ? +(cpuUsageRows.reduce((s, r) => s + r.cluster_avg, 0) / cpuUsageRows.length).toFixed(2)
  : 0;

const memUsedRows = prefCluster.filter(r => r.mod === 'mem_used');
const avgMem = memUsedRows.length > 0
  ? +(memUsedRows.reduce((s, r) => s + r.cluster_avg, 0) / memUsedRows.length).toFixed(0)
  : 0;

// ── 紧凑化: 短 key 名 + 只保留图表需要的字段 ──
function compactCluster(rows) {
  return rows.map(r => [
    r.mod,           // 0: mod
    r.ymd,           // 1: ymd
    r.cluster_avg,   // 2: avg
    r.cluster_min,   // 3: min
    r.cluster_max,   // 4: max
    r.host_count,    // 5: host_count
    r.mod_desc,      // 6: desc
    r.mod_unit,      // 7: unit
    r.tag,           // 8: tag
  ]);
}

function compactHostSummary(rows) {
  // 只保留 util 类指标用于排行榜
  const utilRows = rows.filter(r => r.tag === 'disk_util_percent');
  const hostAgg = {};
  utilRows.forEach(r => {
    if (!hostAgg[r.hostid]) hostAgg[r.hostid] = { sum: 0, cnt: 0 };
    hostAgg[r.hostid].sum += r.overall_avg;
    hostAgg[r.hostid].cnt++;
  });
  return Object.entries(hostAgg)
    .map(([hostid, v]) => [hostid, +(v.sum / v.cnt).toFixed(2)])
    .sort((a, b) => b[1] - a[1]);
}

function compactHosts(rows) {
  return rows.map(r => ({
    id: r.hostid,
    name: r.hostname,
    model: r.model,
    loc: r.location1,
    owner: r.owner,
  }));
}

const out = {
  s: {  // stats
    h: hostData.length,
    dm: modData.filter(r => r.type === 'disk').length,
    pm: modData.filter(r => r.type === 'pref').length,
    du: avgDiskUtil,
    dp: peakDiskUtil,
    cu: avgCpu,
    mu: avgMem,
    dd: diskCluster.length > 0 ? [...new Set(diskCluster.map(r => r.ymd))].length : 0,
    pd: prefCluster.length > 0 ? [...new Set(prefCluster.map(r => r.ymd))].length : 0,
    ds: ymd(Math.min(...allDiskTs)),
    de: ymd(Math.max(...allDiskTs)),
    ps: ymd(Math.min(...allPrefTs)),
    pe: ymd(Math.max(...allPrefTs)),
  },
  dc: compactCluster(diskCluster),
  pc: compactCluster(prefCluster),
  dh: compactHostSummary(diskHostSummary),
  hs: compactHosts(hostData),
  // mod 字典: mod → [desc, unit, tag, type]
  md: Object.fromEntries(modData.map(r => [r.mod, [r.desc, r.unit, r.tag, r.type]])),
};

// 输出为 JS 变量 (避免 fetch CORS 问题)
const js = 'window.__DATA__ = ' + JSON.stringify(out) + ';';
const outPath = path.join(__dirname, 'data.js');
fs.writeFileSync(outPath, js);
const kb = (fs.statSync(outPath).size / 1024).toFixed(1);
console.log(`\n✅ 已生成 data.js (${kb} KB)`);
console.log(`   diskCluster: ${out.dc.length} 行`);
console.log(`   prefCluster: ${out.pc.length} 行`);
console.log(`   diskHostRank: ${out.dh.length} 行`);
