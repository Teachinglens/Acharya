import React, { useEffect, useMemo, useState } from 'react';
import { collection, onSnapshot, query } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { AthleteData, Competition, CustomEventItem, SWIMMING_EVENTS } from '../types';
import {
  formatTimeDiffMs,
  getBirthYear,
  getEntryStatusMeta,
  getKelompokUmur,
  isSameAthlete,
  mergeSwimmingEvents,
  normalizeEventName,
  normalizeGender,
  parseTimeToMs,
  sanitizeAthleteName,
} from '../lib/athleteUtils';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Award,
  Calendar,
  Download,
  ExternalLink,
  Search,
  Timer,
  Trophy,
  UserRound,
} from 'lucide-react';

interface Props {
  competitions: Competition[];
  athletes: AthleteData[];
  customEvents?: CustomEventItem[];
  onOpenEvent?: (competitionId?: string) => void;
}

interface UnifiedRecord {
  id: string;
  source: 'event' | 'manual';
  competitionId?: string;
  competitionName: string;
  location: string;
  date: string;
  athleteKey: string;
  athleteName: string;
  gender: 'Male' | 'Female';
  ku: string;
  birthYear: number;
  school: string;
  eventName: string;
  eventKey: string;
  time: string;
  timeMs: number | null;
  statusKind: 'recorded' | 'non_finish' | 'pending';
  statusLabel: string;
  isPB?: boolean;
  diffFromPbMs?: number | null;
}

interface AthleteSummary {
  key: string;
  name: string;
  gender: 'Male' | 'Female';
  ku: string;
  birthYear: number;
  school: string;
  eventCount: number; // distinct competitions
  entryCount: number; // total entries
  recordedCount: number; // valid numeric times
  pbEventCount: number; // distinct nomor gaya with valid time
  latestDate: string;
}

interface StrokeSummary {
  eventKey: string;
  eventName: string;
  attempts: UnifiedRecord[]; // chronological ascending
  validAttempts: UnifiedRecord[]; // chronological ascending
  bestRecord: UnifiedRecord | null;
  firstValid: UnifiedRecord | null;
  latestValid: UnifiedRecord | null;
  improvementMs: number | null; // firstValid - bestRecord (positive means improved)
}

function escapeCsvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

function formatReadableDate(dateStr: string): string {
  if (!dateStr || dateStr === 'Tanpa Tanggal') return 'Tanpa Tanggal';
  const parsed = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return parsed.toLocaleDateString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function MiniProgressionChart({ points }: { points: UnifiedRecord[] }) {
  if (points.length < 2) return null;
  const width = 220;
  const height = 44;
  const padX = 8;
  const padY = 8;
  const times = points.map(p => p.timeMs as number);
  const minMs = Math.min(...times);
  const maxMs = Math.max(...times);
  const span = Math.max(100, maxMs - minMs);

  const coords = points.map((p, idx) => {
    const x = padX + (idx / Math.max(1, points.length - 1)) * (width - padX * 2);
    // Lower time (faster) sits higher on the chart
    const ratio = ((p.timeMs as number) - minMs) / span;
    const y = padY + ratio * (height - padY * 2);
    return { x, y, record: p };
  });

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(' ');

  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="w-full max-w-[220px] h-11 overflow-visible"
      role="img"
      aria-label="Grafik perkembangan catatan waktu (lebih tinggi berarti lebih cepat)"
    >
      <path
        d={linePath}
        fill="none"
        stroke="#0284c7"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {coords.map(({ x, y, record }) => (
        <circle
          key={record.id}
          cx={x}
          cy={y}
          r={record.isPB ? 3.5 : 2.5}
          fill={record.isPB ? '#059669' : '#0284c7'}
          stroke="#ffffff"
          strokeWidth="1.25"
        >
          <title>{`${record.time} · ${formatReadableDate(record.date)} · ${record.competitionName}`}</title>
        </circle>
      ))}
    </svg>
  );
}

export default function TimeRecordDashboard({
  competitions = [],
  athletes = [],
  customEvents = [],
  onOpenEvent,
}: Props) {
  const [rawEntries, setRawEntries] = useState<any[]>([]);
  const [rawManualResults, setRawManualResults] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [includeManual, setIncludeManual] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [genderFilter, setGenderFilter] = useState<string>('All');
  const [kuFilter, setKuFilter] = useState<string>('All');
  const [eventFilter, setEventFilter] = useState<string>('All');
  const [onlyWithRecords, setOnlyWithRecords] = useState(true);

  const [selectedAthleteKey, setSelectedAthleteKey] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'history' | 'by_stroke'>('history');
  const [sortOrder, setSortOrder] = useState<'desc' | 'asc'>('desc');
  const [athleteEventFilter, setAthleteEventFilter] = useState<string>('All');

  useEffect(() => {
    const qEntries = query(collection(db, 'competition_entries'));
    const qManual = query(collection(db, 'competition_results'));

    let loadedEntries = false;
    let loadedManual = false;

    const markReady = () => {
      if (loadedEntries && loadedManual) setLoading(false);
    };

    const unsubEntries = onSnapshot(
      qEntries,
      snapshot => {
        setRawEntries(snapshot.docs.map(d => ({ id: d.id, ...d.data() })));
        setErrorMsg(null);
        loadedEntries = true;
        markReady();
      },
      error => {
        setErrorMsg('Gagal memuat data catatan waktu dari tab Event.');
        loadedEntries = true;
        markReady();
        handleFirestoreError(error, OperationType.LIST, 'competition_entries');
      }
    );

    const unsubManual = onSnapshot(
      qManual,
      snapshot => {
        setRawManualResults(snapshot.docs.map(d => ({ id: d.id, ...d.data() })));
        loadedManual = true;
        markReady();
      },
      error => {
        loadedManual = true;
        markReady();
        console.error('Manual results listener error:', error);
      }
    );

    return () => {
      unsubEntries();
      unsubManual();
    };
  }, []);

  const competitionById = useMemo(() => {
    const map = new Map<string, Competition>();
    competitions.forEach(c => {
      if (c.id) map.set(c.id, c);
    });
    return map;
  }, [competitions]);

  const allRecords = useMemo<UnifiedRecord[]>(() => {
    const buildRecord = (item: any, source: 'event' | 'manual'): UnifiedRecord => {
      const matchedAthlete = athletes.find(a => isSameAthlete(a.fullName, item.athleteName));
      const officialName = matchedAthlete?.fullName || (item.athleteName || '').trim() || 'Atlet Tanpa Nama';
      const athleteKey = sanitizeAthleteName(officialName);
      const gender = matchedAthlete ? normalizeGender(matchedAthlete.gender) : normalizeGender(item.gender);
      const ku = matchedAthlete ? getKelompokUmur(matchedAthlete.birthDate) : (item.ku || '10');
      const birthYear = matchedAthlete ? getBirthYear(matchedAthlete.birthDate) : 0;
      const school = matchedAthlete?.school?.trim() || '';

      const comp = item.competitionId ? competitionById.get(item.competitionId) : undefined;
      const compName = comp?.name || item.competitionName || (source === 'manual' ? 'Input Manual' : 'Event Renang');
      const compDate = comp?.date || item.date || '';
      const location = comp?.location || '';

      const rawTime = typeof item.time === 'string' ? item.time.trim() : '';
      const timeMs = parseTimeToMs(rawTime);
      const statusMeta = getEntryStatusMeta(rawTime, item.status);
      const eventName = (item.eventName || '').trim() || 'Tanpa Nomor';

      return {
        id: `${source}-${item.id}`,
        source,
        competitionId: item.competitionId,
        competitionName: compName,
        location,
        date: compDate,
        athleteKey,
        athleteName: officialName,
        gender,
        ku,
        birthYear,
        school,
        eventName,
        eventKey: normalizeEventName(eventName),
        time: rawTime,
        timeMs,
        statusKind: statusMeta.kind,
        statusLabel: statusMeta.label,
      };
    };

    const eventRecords = rawEntries.map(item => buildRecord(item, 'event'));
    if (!includeManual) return eventRecords;
    const manualRecords = rawManualResults
      .filter(item => item.time && String(item.time).trim() !== '')
      .map(item => buildRecord(item, 'manual'));
    return [...eventRecords, ...manualRecords];
  }, [rawEntries, rawManualResults, includeManual, athletes, competitionById]);

  const eventOptions = useMemo(() => {
    return mergeSwimmingEvents(
      SWIMMING_EVENTS,
      customEvents.map(c => c.name),
      allRecords.map(r => r.eventName)
    );
  }, [customEvents, allRecords]);

  // Build athlete summaries combining master athletes and any athletes present in Event entries
  const athleteSummaries = useMemo<AthleteSummary[]>(() => {
    const recordsByAthlete = new Map<string, UnifiedRecord[]>();
    allRecords.forEach(rec => {
      if (!rec.athleteKey) return;
      const list = recordsByAthlete.get(rec.athleteKey) || [];
      list.push(rec);
      recordsByAthlete.set(rec.athleteKey, list);
    });

    const summaryMap = new Map<string, AthleteSummary>();

    const registerAthlete = (key: string, base: Omit<AthleteSummary, 'eventCount' | 'entryCount' | 'recordedCount' | 'pbEventCount' | 'latestDate'>) => {
      if (!key || summaryMap.has(key)) return;
      const recs = recordsByAthlete.get(key) || [];
      const distinctComps = new Set<string>();
      const pbEvents = new Set<string>();
      let recordedCount = 0;
      let latestDate = '';

      recs.forEach(r => {
        distinctComps.add(r.competitionId || `${r.competitionName}-${r.date}`);
        if (r.timeMs !== null) {
          recordedCount += 1;
          pbEvents.add(r.eventKey);
        }
        if (r.date && r.date > latestDate) latestDate = r.date;
      });

      summaryMap.set(key, {
        ...base,
        eventCount: distinctComps.size,
        entryCount: recs.length,
        recordedCount,
        pbEventCount: pbEvents.size,
        latestDate,
      });
    };

    athletes.forEach(a => {
      if (!a.fullName || !a.fullName.trim()) return;
      const key = sanitizeAthleteName(a.fullName);
      registerAthlete(key, {
        key,
        name: a.fullName.trim(),
        gender: normalizeGender(a.gender),
        ku: getKelompokUmur(a.birthDate),
        birthYear: getBirthYear(a.birthDate),
        school: a.school?.trim() || '',
      });
    });

    recordsByAthlete.forEach((recs, key) => {
      const first = recs[0];
      registerAthlete(key, {
        key,
        name: first.athleteName,
        gender: first.gender,
        ku: first.ku,
        birthYear: first.birthYear,
        school: first.school,
      });
    });

    return Array.from(summaryMap.values()).sort((a, b) => {
      if (b.entryCount !== a.entryCount) return b.entryCount - a.entryCount;
      return a.name.localeCompare(b.name, 'id');
    });
  }, [allRecords, athletes]);

  const filteredAthletes = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const filterEventKey = eventFilter === 'All' ? null : normalizeEventName(eventFilter);

    const athletesWithEvent = filterEventKey
      ? new Set(allRecords.filter(r => r.eventKey === filterEventKey).map(r => r.athleteKey))
      : null;

    return athleteSummaries.filter(a => {
      if (onlyWithRecords && a.entryCount === 0) return false;
      if (genderFilter !== 'All' && a.gender !== genderFilter) return false;
      if (kuFilter !== 'All' && a.ku !== kuFilter) return false;
      if (athletesWithEvent && !athletesWithEvent.has(a.key)) return false;
      if (q) {
        const hay = `${a.name} ${a.school}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [athleteSummaries, allRecords, searchTerm, genderFilter, kuFilter, eventFilter, onlyWithRecords]);

  // Keep a valid athlete selected so the detail view is immediately populated
  useEffect(() => {
    if (loading) return;
    if (filteredAthletes.length === 0) {
      setSelectedAthleteKey(null);
      return;
    }
    const stillVisible = selectedAthleteKey && filteredAthletes.some(a => a.key === selectedAthleteKey);
    if (!stillVisible) {
      setSelectedAthleteKey(filteredAthletes[0].key);
      setAthleteEventFilter('All');
    }
  }, [filteredAthletes, selectedAthleteKey, loading]);

  const selectedAthlete = useMemo(
    () => athleteSummaries.find(a => a.key === selectedAthleteKey) || null,
    [athleteSummaries, selectedAthleteKey]
  );

  // Enrich selected athlete's records with PB flag and delta from PB per nomor gaya
  const athleteRecords = useMemo<UnifiedRecord[]>(() => {
    if (!selectedAthleteKey) return [];
    const recs = allRecords.filter(r => r.athleteKey === selectedAthleteKey);

    const bestMsByEvent = new Map<string, number>();
    recs.forEach(r => {
      if (r.timeMs === null) return;
      const cur = bestMsByEvent.get(r.eventKey);
      if (cur === undefined || r.timeMs < cur) {
        bestMsByEvent.set(r.eventKey, r.timeMs);
      }
    });

    return recs.map(r => {
      if (r.timeMs === null) {
        return { ...r, isPB: false, diffFromPbMs: null };
      }
      const best = bestMsByEvent.get(r.eventKey)!;
      const diff = r.timeMs - best;
      return {
        ...r,
        isPB: diff === 0,
        diffFromPbMs: diff,
      };
    });
  }, [allRecords, selectedAthleteKey]);

  const athleteEventOptions = useMemo(() => {
    return mergeSwimmingEvents(athleteRecords.map(r => r.eventName));
  }, [athleteRecords]);

  const visibleAthleteRecords = useMemo(() => {
    const filterKey = athleteEventFilter === 'All' ? null : normalizeEventName(athleteEventFilter);
    const filtered = filterKey
      ? athleteRecords.filter(r => r.eventKey === filterKey)
      : athleteRecords;

    return [...filtered].sort((a, b) => {
      const dateCmp = (a.date || '').localeCompare(b.date || '');
      if (dateCmp !== 0) return sortOrder === 'desc' ? -dateCmp : dateCmp;
      const compCmp = a.competitionName.localeCompare(b.competitionName, 'id');
      if (compCmp !== 0) return compCmp;
      return a.eventName.localeCompare(b.eventName, 'id');
    });
  }, [athleteRecords, athleteEventFilter, sortOrder]);

  const strokeSummaries = useMemo<StrokeSummary[]>(() => {
    const groups = new Map<string, UnifiedRecord[]>();
    visibleAthleteRecords.forEach(r => {
      const arr = groups.get(r.eventKey) || [];
      arr.push(r);
      groups.set(r.eventKey, arr);
    });

    return Array.from(groups.entries())
      .map(([eventKey, list]) => {
        const chronological = [...list].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
        const valid = chronological.filter(r => r.timeMs !== null);
        const bestRecord =
          valid.length > 0
            ? valid.reduce((best, cur) => ((cur.timeMs as number) < (best.timeMs as number) ? cur : best))
            : null;
        const firstValid = valid.length > 0 ? valid[0] : null;
        const latestValid = valid.length > 0 ? valid[valid.length - 1] : null;
        const improvementMs =
          firstValid && bestRecord && valid.length >= 2
            ? (firstValid.timeMs as number) - (bestRecord.timeMs as number)
            : null;

        return {
          eventKey,
          eventName: list[0].eventName,
          attempts: chronological,
          validAttempts: valid,
          bestRecord,
          firstValid,
          latestValid,
          improvementMs,
        };
      })
      .sort((a, b) => a.eventName.localeCompare(b.eventName, 'id'));
  }, [visibleAthleteRecords]);

  const handleExportCsv = () => {
    if (!selectedAthlete || athleteRecords.length === 0) return;
    const headers = ['Nama Atlet', 'Gender', 'KU', 'Nama Event', 'Tanggal', 'Lokasi', 'Nomor Gaya', 'Catatan Waktu', 'Status', 'Personal Best', 'Selisih dari PB', 'Sumber'];
    const rows = visibleAthleteRecords.map(r => [
      selectedAthlete.name,
      selectedAthlete.gender === 'Male' ? 'Laki-laki' : 'Perempuan',
      `KU ${selectedAthlete.ku}`,
      r.competitionName,
      r.date || '-',
      r.location || '-',
      r.eventName,
      r.time || '-',
      r.statusLabel,
      r.isPB ? 'Ya' : 'Tidak',
      r.diffFromPbMs === null || r.diffFromPbMs === undefined
        ? '-'
        : r.diffFromPbMs === 0
          ? 'PB'
          : formatTimeDiffMs(r.diffFromPbMs),
      r.source === 'event' ? 'Tab Event' : 'Input Manual',
    ]);

    const csvContent = [
      headers.map(escapeCsvCell).join(','),
      ...rows.map(row => row.map(escapeCsvCell).join(',')),
    ].join('\n');

    const blob = new Blob([`\uFEFF${csvContent}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const slug = sanitizeAthleteName(selectedAthlete.name).replace(/\s+/g, '-') || 'atlet';
    link.download = `time-record-${slug}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col gap-6">
      {/* Header bar */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="text-2xl md:text-3xl font-serif font-semibold text-slate-900 tracking-tight">
            Time Record Atlet
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Riwayat catatan waktu lengkap per atlet dari seluruh perlombaan di tab Event.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
            <button
              type="button"
              onClick={() => setIncludeManual(false)}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                !includeManual ? 'bg-brand-blue text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sumber: Tab Event
            </button>
            <button
              type="button"
              onClick={() => setIncludeManual(true)}
              className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                includeManual ? 'bg-brand-blue text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              + Data Manual
            </button>
          </div>
          {onOpenEvent && (
            <button
              type="button"
              onClick={() => onOpenEvent()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:border-brand-blue hover:text-brand-blue transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Buka Tab Event <ExternalLink size={13} />
            </button>
          )}
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-semibold text-red-700">
          {errorMsg}
        </div>
      )}

      {/* Main Master-Detail Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-[310px_1fr] gap-6 items-start">
        {/* Left: Athlete Directory */}
        <aside className="bg-white border border-slate-200 rounded-2xl overflow-hidden flex flex-col">
          <div className="p-4 border-b border-slate-100 space-y-3">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                placeholder="Cari nama atau sekolah..."
                className="w-full pl-9 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-800 outline-none focus:border-brand-blue"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <select
                value={genderFilter}
                onChange={e => setGenderFilter(e.target.value)}
                className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 outline-none focus:border-brand-blue"
              >
                <option value="All">Semua Gender</option>
                <option value="Male">Laki-laki</option>
                <option value="Female">Perempuan</option>
              </select>
              <select
                value={kuFilter}
                onChange={e => setKuFilter(e.target.value)}
                className="px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 outline-none focus:border-brand-blue"
              >
                <option value="All">Semua KU</option>
                <option value="6">KU-6</option>
                <option value="8">KU-8</option>
                <option value="10">KU-10</option>
                <option value="12">KU-12</option>
                <option value="14">KU-14</option>
                <option value="16">KU-16</option>
                <option value="Senior">Senior</option>
              </select>
            </div>

            <select
              value={eventFilter}
              onChange={e => setEventFilter(e.target.value)}
              className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 outline-none focus:border-brand-blue"
            >
              <option value="All">Semua Nomor Gaya</option>
              {eventOptions.map(ev => (
                <option key={ev} value={ev}>
                  {ev}
                </option>
              ))}
            </select>

            <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none pt-0.5">
              <input
                type="checkbox"
                checked={onlyWithRecords}
                onChange={e => setOnlyWithRecords(e.target.checked)}
                className="rounded border-slate-300 text-brand-blue focus:ring-brand-blue"
              />
              <span>Hanya atlet dengan riwayat event</span>
            </label>
          </div>

          <div className="px-4 py-2 bg-slate-50 border-b border-slate-100 flex items-center justify-between text-[11px] font-semibold text-slate-500">
            <span>Daftar Atlet</span>
            <span className="tabular-nums">{filteredAthletes.length} atlet</span>
          </div>

          <div className="max-h-[540px] overflow-y-auto divide-y divide-slate-100">
            {loading ? (
              Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="px-4 py-3.5 animate-pulse space-y-2">
                  <div className="h-3.5 w-3/4 bg-slate-100 rounded" />
                  <div className="h-2.5 w-1/2 bg-slate-100 rounded" />
                </div>
              ))
            ) : filteredAthletes.length === 0 ? (
              <div className="px-4 py-10 text-center space-y-2">
                <UserRound className="w-6 h-6 text-slate-300 mx-auto" />
                <p className="text-xs font-semibold text-slate-600">Tidak ada atlet ditemukan</p>
                <p className="text-[11px] text-slate-400">
                  Coba ubah filter atau matikan centang riwayat event.
                </p>
              </div>
            ) : (
              filteredAthletes.map(athlete => {
                const isActive = athlete.key === selectedAthleteKey;
                return (
                  <button
                    key={athlete.key}
                    type="button"
                    onClick={() => {
                      setSelectedAthleteKey(athlete.key);
                      setAthleteEventFilter('All');
                    }}
                    className={`w-full text-left px-4 py-3.5 transition-colors cursor-pointer ${
                      isActive ? 'bg-brand-blue/5' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={`text-sm font-semibold leading-snug ${
                          isActive ? 'text-brand-blue' : 'text-slate-900'
                        }`}
                      >
                        {athlete.name}
                      </span>
                      <span className="text-[11px] font-semibold tabular-nums text-slate-500 whitespace-nowrap shrink-0 pt-0.5">
                        {athlete.eventCount} event
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-xs text-slate-500 tabular-nums">
                      <span>{athlete.gender === 'Male' ? 'Laki-laki' : 'Perempuan'}</span>
                      <span aria-hidden="true">·</span>
                      <span>KU {athlete.ku}</span>
                      <span aria-hidden="true">·</span>
                      <span>{athlete.recordedCount} waktu</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Right: Athlete Time Record Detail */}
        <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden min-h-[520px] flex flex-col">
          {loading ? (
            <div className="p-8 space-y-6 animate-pulse">
              <div className="h-7 w-64 bg-slate-100 rounded" />
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 py-4 border-y border-slate-100">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="space-y-2">
                    <div className="h-3 w-20 bg-slate-100 rounded" />
                    <div className="h-7 w-12 bg-slate-100 rounded" />
                  </div>
                ))}
              </div>
              <div className="space-y-3">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="h-10 bg-slate-50 rounded" />
                ))}
              </div>
            </div>
          ) : !selectedAthlete ? (
            <div className="flex-1 flex flex-col items-center justify-center p-12 text-center">
              <Trophy className="w-8 h-8 text-slate-300 mb-3" />
              <h2 className="text-base font-semibold text-slate-800">Belum Ada Catatan Event</h2>
              <p className="text-sm text-slate-500 max-w-md mt-1.5">
                {allRecords.length === 0
                  ? 'Belum ada atlet yang terdaftar atau tercatat waktunya di tab Event. Tambahkan perlombaan dan entri atlet untuk mulai memantau progres.'
                  : 'Tidak ada atlet yang cocok dengan filter saat ini. Sesuaikan pencarian atau filter di panel kiri.'}
              </p>
              {onOpenEvent && (
                <button
                  type="button"
                  onClick={() => onOpenEvent()}
                  className="mt-5 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-brand-blue text-white text-xs font-semibold hover:bg-brand-navy transition-colors cursor-pointer"
                >
                  Ke Tab Event <ArrowRight size={14} />
                </button>
              )}
            </div>
          ) : (
            <>
              {/* Athlete Profile Header */}
              <div className="p-6 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className="text-2xl font-serif font-semibold text-slate-900 leading-tight">
                    {selectedAthlete.name}
                  </h2>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 tabular-nums">
                    <span className="font-medium text-slate-700">
                      {selectedAthlete.gender === 'Male' ? 'Laki-laki' : 'Perempuan'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>KU {selectedAthlete.ku}</span>
                    {selectedAthlete.birthYear > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>Lahir {selectedAthlete.birthYear}</span>
                      </>
                    )}
                    {selectedAthlete.school && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{selectedAthlete.school}</span>
                      </>
                    )}
                  </div>
                </div>

                {athleteRecords.length > 0 && (
                  <button
                    type="button"
                    onClick={handleExportCsv}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:border-brand-blue hover:text-brand-blue transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Download size={14} /> Ekspor CSV
                  </button>
                )}
              </div>

              {/* Unboxed KPI Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-100 border-b border-slate-200 bg-slate-50/40">
                <div className="px-6 py-4">
                  <div className="text-[11px] font-semibold text-slate-500">Event Diikuti</div>
                  <div className="text-2xl font-bold text-slate-900 tabular-nums mt-0.5">
                    {selectedAthlete.eventCount}
                  </div>
                </div>
                <div className="px-6 py-4">
                  <div className="text-[11px] font-semibold text-slate-500">Total Nomor Lomba</div>
                  <div className="text-2xl font-bold text-slate-900 tabular-nums mt-0.5">
                    {selectedAthlete.entryCount}
                  </div>
                </div>
                <div className="px-6 py-4">
                  <div className="text-[11px] font-semibold text-slate-500">Waktu Tercatat</div>
                  <div className="text-2xl font-bold text-brand-blue tabular-nums mt-0.5">
                    {selectedAthlete.recordedCount}
                  </div>
                </div>
                <div className="px-6 py-4">
                  <div className="text-[11px] font-semibold text-slate-500">Personal Best (Gaya)</div>
                  <div className="text-2xl font-bold text-emerald-700 tabular-nums mt-0.5">
                    {selectedAthlete.pbEventCount}
                  </div>
                </div>
              </div>

              {/* View Controls */}
              {athleteRecords.length > 0 && (
                <div className="px-6 py-3.5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
                  <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                    <button
                      type="button"
                      onClick={() => setViewMode('history')}
                      className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        viewMode === 'history' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      Riwayat Semua Event
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode('by_stroke')}
                      className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        viewMode === 'by_stroke' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-800'
                      }`}
                    >
                      Ringkasan per Gaya
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={athleteEventFilter}
                      onChange={e => setAthleteEventFilter(e.target.value)}
                      className="px-3 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 outline-none focus:border-brand-blue"
                    >
                      <option value="All">Semua Nomor ({athleteEventOptions.length})</option>
                      {athleteEventOptions.map(ev => (
                        <option key={ev} value={ev}>
                          {ev}
                        </option>
                      ))}
                    </select>

                    {viewMode === 'history' && (
                      <button
                        type="button"
                        onClick={() => setSortOrder(prev => (prev === 'desc' ? 'asc' : 'desc'))}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-600 hover:border-brand-blue hover:text-brand-blue transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {sortOrder === 'desc' ? <ArrowDown size={13} /> : <ArrowUp size={13} />}
                        {sortOrder === 'desc' ? 'Terbaru' : 'Terlama'}
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Content Body */}
              {athleteRecords.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center p-12 text-center">
                  <Timer className="w-7 h-7 text-slate-300 mb-2.5" />
                  <p className="text-sm font-semibold text-slate-700">
                    {selectedAthlete.name} belum mengikuti event apa pun
                  </p>
                  <p className="text-xs text-slate-500 mt-1 max-w-sm">
                    Daftarkan atlet pada perlombaan di tab Event agar seluruh catatan waktu muncul otomatis di sini.
                  </p>
                </div>
              ) : viewMode === 'history' ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50/70 border-b border-slate-200 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                        <th className="py-3 px-6">Event & Tanggal</th>
                        <th className="py-3 px-4">Nomor Gaya</th>
                        <th className="py-3 px-4 text-right">Catatan Waktu</th>
                        <th className="py-3 px-4">Status / Selisih PB</th>
                        {onOpenEvent && <th className="py-3 px-6 text-right">Aksi</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {visibleAthleteRecords.map(rec => (
                        <tr key={rec.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="py-3.5 px-6">
                            <div className="text-sm font-semibold text-slate-900">
                              {rec.competitionName}
                              {includeManual && rec.source === 'manual' && (
                                <span className="ml-2 text-[11px] font-medium text-slate-400">
                                  · Manual
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-1.5 tabular-nums">
                              <Calendar size={11} className="text-slate-400 shrink-0" />
                              <span>{formatReadableDate(rec.date)}</span>
                              {rec.location && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>{rec.location}</span>
                                </>
                              )}
                            </div>
                          </td>
                          <td className="py-3.5 px-4">
                            <span className="text-xs font-semibold uppercase tracking-wide text-brand-blue">
                              {rec.eventName}
                            </span>
                          </td>
                          <td className="py-3.5 px-4 text-right">
                            {rec.statusKind === 'recorded' ? (
                              <span
                                className={`text-base font-bold tabular-nums ${
                                  rec.isPB ? 'text-emerald-700' : 'text-slate-900'
                                }`}
                              >
                                {rec.time}
                              </span>
                            ) : (
                              <span className="text-xs font-medium text-slate-400 tabular-nums">—</span>
                            )}
                          </td>
                          <td className="py-3.5 px-4">
                            {rec.statusKind === 'recorded' ? (
                              rec.isPB ? (
                                <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                                  <Award size={13} /> Personal Best
                                </span>
                              ) : (
                                <span className="text-xs font-medium text-slate-600 tabular-nums">
                                  {formatTimeDiffMs(rec.diffFromPbMs || 0)} dari PB
                                </span>
                              )
                            ) : rec.statusKind === 'non_finish' ? (
                              <span className="text-xs font-semibold text-amber-700">
                                {rec.statusLabel}
                              </span>
                            ) : (
                              <span className="text-xs font-medium text-slate-500">
                                Belum Tercatat
                              </span>
                            )}
                          </td>
                          {onOpenEvent && (
                            <td className="py-3.5 px-6 text-right">
                              {rec.source === 'event' && rec.competitionId ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenEvent(rec.competitionId)}
                                  className="text-xs font-semibold text-brand-blue hover:text-brand-navy whitespace-nowrap cursor-pointer"
                                >
                                  Lihat
                                </button>
                              ) : (
                                <span className="text-xs text-slate-300">—</span>
                              )}
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="divide-y divide-slate-200">
                  {strokeSummaries.map(group => (
                    <div key={group.eventKey} className="p-6 space-y-4">
                      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                        <div>
                          <h3 className="text-sm font-bold uppercase tracking-wide text-brand-blue">
                            {group.eventName}
                          </h3>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 tabular-nums">
                            <span>{group.attempts.length} kali turun</span>
                            <span aria-hidden="true">·</span>
                            <span>{group.validAttempts.length} waktu tercatat</span>
                            {group.bestRecord && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>
                                  PB diraih di {group.bestRecord.competitionName} ({formatReadableDate(group.bestRecord.date)})
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-6 shrink-0">
                          {group.validAttempts.length >= 2 && (
                            <div className="hidden sm:block">
                              <MiniProgressionChart points={group.validAttempts} />
                            </div>
                          )}
                          <div className="text-right">
                            <div className="text-[11px] font-semibold text-slate-500">Personal Best</div>
                            <div className="text-xl font-bold text-emerald-700 tabular-nums leading-tight">
                              {group.bestRecord ? group.bestRecord.time : '—'}
                            </div>
                            {group.improvementMs !== null && group.improvementMs > 0 && (
                              <div className="text-[11px] font-semibold text-emerald-700 tabular-nums mt-0.5">
                                Membaik {formatTimeDiffMs(-group.improvementMs)}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="overflow-x-auto">
                        <table className="w-full text-left border-collapse">
                          <thead>
                            <tr className="border-b border-slate-100 text-[11px] font-semibold text-slate-400">
                              <th className="py-2 pr-4">Tanggal</th>
                              <th className="py-2 px-4">Event</th>
                              <th className="py-2 px-4 text-right">Waktu</th>
                              <th className="py-2 pl-4">Keterangan</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {group.attempts.map(att => (
                              <tr key={att.id} className="text-xs">
                                <td className="py-2 pr-4 text-slate-600 tabular-nums whitespace-nowrap">
                                  {formatReadableDate(att.date)}
                                </td>
                                <td className="py-2 px-4 font-medium text-slate-800">
                                  {att.competitionName}
                                </td>
                                <td className="py-2 px-4 text-right font-bold tabular-nums whitespace-nowrap">
                                  {att.statusKind === 'recorded' ? (
                                    <span className={att.isPB ? 'text-emerald-700' : 'text-slate-800'}>
                                      {att.time}
                                    </span>
                                  ) : (
                                    <span className="text-slate-400 font-normal">—</span>
                                  )}
                                </td>
                                <td className="py-2 pl-4 whitespace-nowrap">
                                  {att.statusKind === 'recorded' ? (
                                    att.isPB ? (
                                      <span className="font-semibold text-emerald-700">PB</span>
                                    ) : (
                                      <span className="text-slate-500 tabular-nums">
                                        {formatTimeDiffMs(att.diffFromPbMs || 0)}
                                      </span>
                                    )
                                  ) : att.statusKind === 'non_finish' ? (
                                    <span className="font-semibold text-amber-700">{att.statusLabel}</span>
                                  ) : (
                                    <span className="text-slate-400">Belum Tercatat</span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
