import React, { useState, useEffect, useMemo, useRef } from 'react';
import { collection, addDoc, query, orderBy, onSnapshot, updateDoc, doc, serverTimestamp, deleteDoc, deleteField, getDocs, where, writeBatch } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { Competition, CompetitionEntry, AthleteData, SWIMMING_EVENTS, CustomEventItem } from '../types';
import { getKelompokUmur, normalizeGender, isSameAthlete, mergeSwimmingEvents, normalizeEventName } from '../lib/athleteUtils';
import { downloadCompetitionExcelTemplate, parseCompetitionExcelTemplate, ParsedTemplateResult } from '../lib/excelTemplate';
import { Plus, Trophy, Trash2, ArrowLeft, Loader2, Calendar, SlidersHorizontal, X, Check, FileSpreadsheet, Upload } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';

interface Props {
  athletes: AthleteData[];
  customEvents?: CustomEventItem[];
  filterKU?: string;
  isAdmin?: boolean;
  initialCompId?: string | null;
  onClearInitialComp?: () => void;
}

const CUSTOM_DISTANCES = ['25M', '50M', '100M', '200M', '400M', '800M', '1500M', '4x25M', '4x50M', '4x100M'];
const CUSTOM_STYLES = ['gaya bebas', 'gaya dada', 'gaya Punggung', 'gaya Kupu', 'gaya ganti', 'papan bebas', 'papan dada', 'estafet gaya bebas', 'estafet gaya ganti'];

export default function CompetitionManager({
  athletes,
  customEvents = [],
  filterKU = 'All',
  isAdmin = false,
  initialCompId = null,
  onClearInitialComp,
}: Props) {
  const [competitions, setCompetitions] = useState<Competition[]>([]);
  const [selectedComp, setSelectedComp] = useState<Competition | null>(null);
  const [entries, setEntries] = useState<CompetitionEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [isAddingComp, setIsAddingComp] = useState(false);
  const [isAddingEntry, setIsAddingEntry] = useState(false);
  const [isManagingCustomEvents, setIsManagingCustomEvents] = useState(false);
  const [selectedAthletes, setSelectedAthletes] = useState<string[]>([]);
  const [selectedEvents, setSelectedEvents] = useState<string[]>([]);
  const [athleteSearch, setAthleteSearch] = useState('');
  const [customEventInput, setCustomEventInput] = useState('');
  const [selectedDistance, setSelectedDistance] = useState('');
  const [selectedStyle, setSelectedStyle] = useState('');
  const [savingCustomEvent, setSavingCustomEvent] = useState(false);
  const [timeDrafts, setTimeDrafts] = useState<Record<string, string>>({});
  const [savingEntryIds, setSavingEntryIds] = useState<Record<string, boolean>>({});
  const [savedEntryIds, setSavedEntryIds] = useState<Record<string, boolean>>({});
  const [errorEntryIds, setErrorEntryIds] = useState<Record<string, boolean>>({});
  const [strokeFilter, setStrokeFilter] = useState<string>('All');
  const [exactEventFilter, setExactEventFilter] = useState<string>('All');
  const [downloadingCompId, setDownloadingCompId] = useState<string | null>(null);
  const [parsingUpload, setParsingUpload] = useState(false);
  const [importingUpload, setImportingUpload] = useState(false);
  const [uploadPreview, setUploadPreview] = useState<ParsedTemplateResult | null>(null);
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [saveNewCustomEvents, setSaveNewCustomEvents] = useState(true);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<{
    id: string;
    type: 'competition' | 'entry' | 'custom_event';
    title: string;
  } | null>(null);

  const availableEvents = useMemo(() => {
    return mergeSwimmingEvents(
      SWIMMING_EVENTS,
      customEvents.map(ev => ev.name),
      entries.map(e => e.eventName)
    );
  }, [customEvents, entries]);

  const strokeFilterOptions = useMemo(() => {
    const base = ['Bebas', 'Dada', 'Punggung', 'Kupu', 'Papan'];
    const extras = ['Ganti', 'Estafet'];
    const joined = availableEvents.join(' ').toLowerCase();
    const dynamicExtras = extras.filter(label => joined.includes(label.toLowerCase()));
    return [...base, ...dynamicExtras];
  }, [availableEvents]);

  const filteredEntries = useMemo(() => {
    return entries.filter(entry => {
      if (strokeFilter !== 'All' && !entry.eventName.toLowerCase().includes(strokeFilter.toLowerCase())) {
        return false;
      }
      if (exactEventFilter !== 'All' && normalizeEventName(entry.eventName) !== normalizeEventName(exactEventFilter)) {
        return false;
      }
      if (filterKU !== 'All') {
        const athlete = athletes.find(a => isSameAthlete(a.fullName, entry.athleteName));
        if (!athlete || !athlete.birthDate) return false;
        const entryKU = getKelompokUmur(athlete.birthDate);
        if (entryKU !== filterKU) return false;
      }
      return true;
    });
  }, [entries, strokeFilter, exactEventFilter, filterKU, athletes]);

  const customEventByNorm = useMemo(() => {
    const map = new Map<string, CustomEventItem>();
    customEvents.forEach(item => {
      map.set(normalizeEventName(item.name), item);
    });
    return map;
  }, [customEvents]);

  const defaultEventNorms = useMemo(
    () => new Set(SWIMMING_EVENTS.map(ev => normalizeEventName(ev))),
    []
  );

  useEffect(() => {
    if (!feedback || feedback.type === 'error') return;
    const timer = window.setTimeout(() => setFeedback(null), 4000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  useEffect(() => {
    const q = query(collection(db, 'competitions'), orderBy('createdAt', 'desc'));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        setCompetitions(snapshot.docs.map(d => ({ id: d.id, ...d.data() } as Competition)));
        setLoading(false);
      },
      (error) => {
        setLoading(false);
        handleFirestoreError(error, OperationType.LIST, 'competitions');
      }
    );
    return unsubscribe;
  }, []);

  useEffect(() => {
    if (!initialCompId || competitions.length === 0) return;
    const match = competitions.find(c => c.id === initialCompId);
    if (match) {
      setSelectedComp(match);
      onClearInitialComp?.();
    }
  }, [initialCompId, competitions, onClearInitialComp]);

  useEffect(() => {
    if (!selectedComp) {
      setEntries([]);
      return;
    }
    const q = query(collection(db, 'competition_entries'), where('competitionId', '==', selectedComp.id));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const nextEntries = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as CompetitionEntry));
        setEntries(nextEntries);
        setTimeDrafts(prev => {
          const next = { ...prev };
          const validIds = new Set<string>();
          nextEntries.forEach(entry => {
            if (!entry.id) return;
            validIds.add(entry.id);
            if (!(entry.id in next)) {
              next[entry.id] = entry.time || '';
            }
          });
          Object.keys(next).forEach(id => {
            if (!validIds.has(id)) delete next[id];
          });
          return next;
        });
      },
      (error) => {
        handleFirestoreError(error, OperationType.LIST, 'competition_entries');
      }
    );
    return unsubscribe;
  }, [selectedComp]);

  const handleComposeCustom = (distance: string, style: string) => {
    setSelectedDistance(distance);
    setSelectedStyle(style);
    const combined = [distance, style].filter(Boolean).join(' ').trim();
    setCustomEventInput(combined);
  };

  const handleAddCustomEvent = async (autoSelect = false) => {
    const trimmed = customEventInput.trim().replace(/\s+/g, ' ');
    if (!trimmed) {
      setFeedback({ type: 'error', message: 'Masukkan nama nomor gaya terlebih dahulu.' });
      return;
    }
    if (trimmed.length > 100) {
      setFeedback({ type: 'error', message: 'Nama nomor gaya maksimal 100 karakter.' });
      return;
    }

    const norm = normalizeEventName(trimmed);
    const existing = availableEvents.find(ev => normalizeEventName(ev) === norm);
    if (existing) {
      if (autoSelect && !selectedEvents.includes(existing)) {
        setSelectedEvents(prev => [...prev, existing]);
      }
      setFeedback({ type: 'success', message: `Nomor "${existing}" sudah tersedia dan siap dipilih.` });
      setCustomEventInput('');
      setSelectedDistance('');
      setSelectedStyle('');
      return;
    }

    setSavingCustomEvent(true);
    try {
      await addDoc(collection(db, 'custom_events'), {
        name: trimmed,
        createdAt: serverTimestamp(),
      });
      if (autoSelect) {
        setSelectedEvents(prev => (prev.includes(trimmed) ? prev : [...prev, trimmed]));
      }
      setCustomEventInput('');
      setSelectedDistance('');
      setSelectedStyle('');
      setFeedback({ type: 'success', message: `Nomor gaya "${trimmed}" berhasil ditambahkan.` });
    } catch (err) {
      console.error('Add custom event error:', err);
      setFeedback({ type: 'error', message: 'Gagal menyimpan nomor gaya custom. Pastikan Anda login sebagai admin.' });
    } finally {
      setSavingCustomEvent(false);
    }
  };

  const executeDeleteCustomEvent = async (eventId: string, name: string) => {
    try {
      await deleteDoc(doc(db, 'custom_events', eventId));
      setSelectedEvents(prev => prev.filter(ev => normalizeEventName(ev) !== normalizeEventName(name)));
      setFeedback({ type: 'success', message: `Nomor gaya custom "${name}" dihapus dari daftar pilihan.` });
    } catch (err) {
      console.error('Delete custom event error:', err);
      setFeedback({ type: 'error', message: 'Gagal menghapus nomor gaya custom.' });
    }
  };

  const handleDownloadTemplate = async (comp: Competition, knownEntries?: CompetitionEntry[]) => {
    if (!comp.id) return;
    setDownloadingCompId(comp.id);
    try {
      let compEntries: CompetitionEntry[] = knownEntries || [];
      if (!knownEntries) {
        const snap = await getDocs(
          query(collection(db, 'competition_entries'), where('competitionId', '==', comp.id))
        );
        compEntries = snap.docs.map(d => ({ id: d.id, ...d.data() } as CompetitionEntry));
      }
      const eventsList = mergeSwimmingEvents(
        SWIMMING_EVENTS,
        customEvents.map(ev => ev.name),
        compEntries.map(e => e.eventName)
      );
      const fileName = downloadCompetitionExcelTemplate({
        competition: comp,
        entries: compEntries,
        athletes,
        availableEvents: eventsList,
      });
      setFeedback({
        type: 'success',
        message: `Template Excel "${fileName}" berhasil diunduh.`,
      });
    } catch (err) {
      console.error('Excel export error:', err);
      setFeedback({
        type: 'error',
        message: 'Gagal membuat template Excel. Silakan coba lagi.',
      });
    } finally {
      setDownloadingCompId(null);
    }
  };

  const handleUploadFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset input so selecting the same file again still triggers onChange
    e.target.value = '';
    if (!file || !selectedComp?.id) return;
    if (!isAdmin) {
      setFeedback({ type: 'error', message: 'Login sebagai admin terlebih dahulu untuk upload template Excel.' });
      return;
    }

    setParsingUpload(true);
    try {
      const parsed = await parseCompetitionExcelTemplate(file, athletes, entries, availableEvents);
      setSkipDuplicates(true);
      setSaveNewCustomEvents(true);
      setUploadPreview(parsed);
    } catch (err) {
      console.error('Parse upload error:', err);
      setFeedback({
        type: 'error',
        message: err instanceof Error ? err.message : 'Gagal membaca file Excel. Pastikan format sesuai template.',
      });
    } finally {
      setParsingUpload(false);
    }
  };

  const handleConfirmUploadImport = async () => {
    if (!selectedComp?.id || !uploadPreview) return;
    const toImport = uploadPreview.entries.filter(item => !skipDuplicates || !item.isDuplicate);
    if (toImport.length === 0) {
      setFeedback({ type: 'error', message: 'Tidak ada entri baru untuk diimport.' });
      return;
    }

    setImportingUpload(true);
    try {
      // Save any new custom events first so they appear in Event, Best Time, and Time Record filters
      if (saveNewCustomEvents && uploadPreview.newCustomEvents.length > 0) {
        const customBatch = writeBatch(db);
        uploadPreview.newCustomEvents.forEach(evName => {
          const ref = doc(collection(db, 'custom_events'));
          customBatch.set(ref, {
            name: evName.slice(0, 100),
            createdAt: serverTimestamp(),
          });
        });
        await customBatch.commit();
      }

      // Commit competition entries in safe batches (max 450 per Firestore batch)
      const CHUNK_SIZE = 450;
      for (let i = 0; i < toImport.length; i += CHUNK_SIZE) {
        const chunk = toImport.slice(i, i + CHUNK_SIZE);
        const batch = writeBatch(db);
        chunk.forEach(item => {
          const ref = doc(collection(db, 'competition_entries'));
          const payload: Record<string, any> = {
            competitionId: selectedComp.id,
            competitionName: selectedComp.name,
            date: selectedComp.date,
            athleteName: item.athleteName,
            athleteId: item.athleteId || '',
            gender: item.gender,
            ku: item.ku,
            eventName: item.eventName,
            status: item.time
              ? item.time.toUpperCase() === 'DNS'
                ? 'dns'
                : 'finished'
              : 'registered',
          };
          if (item.time) {
            payload.time = item.time;
          }
          batch.set(ref, payload);
        });
        await batch.commit();
      }

      const skippedDupCount = uploadPreview.entries.length - toImport.length;
      const customNote =
        saveNewCustomEvents && uploadPreview.newCustomEvents.length > 0
          ? ` (+${uploadPreview.newCustomEvents.length} nomor gaya custom baru)`
          : '';
      setUploadPreview(null);
      setFeedback({
        type: 'success',
        message: `Berhasil mengimport ${toImport.length} entri dari Excel${customNote}${skippedDupCount > 0 ? `. ${skippedDupCount} duplikat dilewati.` : '.'}`,
      });
    } catch (err) {
      console.error('Import upload error:', err);
      setFeedback({
        type: 'error',
        message: 'Gagal mengimport data Excel ke database: ' + (err instanceof Error ? err.message : 'Pastikan Anda login sebagai admin.'),
      });
    } finally {
      setImportingUpload(false);
    }
  };

  const addCompetition = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const formData = new FormData(e.currentTarget);
    const name = String(formData.get('name') || '').trim();
    const date = String(formData.get('date') || '').trim();
    const location = String(formData.get('location') || '').trim();
    try {
      const docRef = await addDoc(collection(db, 'competitions'), {
        name,
        date,
        location,
        status: 'upcoming',
        createdAt: serverTimestamp()
      });
      const newComp: Competition = {
        id: docRef.id,
        name,
        date,
        location,
        status: 'upcoming',
        createdAt: new Date(),
      };
      setIsAddingComp(false);
      setSelectedComp(newComp);
      setStrokeFilter('All');
      setExactEventFilter('All');
      setFeedback({
        type: 'success',
        message: `Perlombaan "${name}" berhasil dibuat. Klik tombol "Template Excel" untuk mengunduh format pendaftaran atlet.`,
      });
    } catch (err) {
      console.error(err);
      setFeedback({ type: 'error', message: 'Gagal menambah kompetisi: ' + (err instanceof Error ? err.message : 'Pastikan Anda login sebagai admin.') });
    }
  };

  const addEntry = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selectedComp?.id || selectedAthletes.length === 0 || selectedEvents.length === 0) return;
    
    setLoading(true);
    try {
      const promises = selectedAthletes.flatMap(athleteName => {
        const athlete = athletes.find(a => isSameAthlete(a.fullName, athleteName));
        const gender = normalizeGender(athlete?.gender);
        const ku = getKelompokUmur(athlete?.birthDate);

        return selectedEvents.map(eventName => 
          addDoc(collection(db, 'competition_entries'), {
            competitionId: selectedComp.id,
            competitionName: selectedComp.name,
            date: selectedComp.date,
            athleteName: athlete?.fullName || athleteName,
            athleteId: athlete?.id || '',
            gender,
            ku,
            eventName,
            status: 'registered'
          })
        )
      });
      
      await Promise.all(promises);
      setIsAddingEntry(false);
      setSelectedAthletes([]);
      setSelectedEvents([]);
      setFeedback({ type: 'success', message: 'Atlet dan nomor lomba berhasil didaftarkan.' });
    } catch (err) {
      console.error(err);
      setFeedback({ type: 'error', message: 'Gagal mendaftarkan atlet: ' + (err instanceof Error ? err.message : 'Pastikan Anda login sebagai admin.') });
    } finally {
      setLoading(false);
    }
  };

  const updateTime = async (entryId: string, rawTime: string) => {
    const entry = entries.find(e => e.id === entryId);
    if (!entry) return;
    if (!isAdmin) {
      setFeedback({ type: 'error', message: 'Login sebagai admin terlebih dahulu untuk menginput catatan waktu.' });
      return;
    }

    const cleanedTime = rawTime.trim();
    const currentSaved = (entry.time || '').trim();
    if (cleanedTime === currentSaved) return;

    setSavingEntryIds(prev => ({ ...prev, [entryId]: true }));
    setErrorEntryIds(prev => ({ ...prev, [entryId]: false }));
    setSavedEntryIds(prev => ({ ...prev, [entryId]: false }));

    try {
      if (cleanedTime === '') {
        await updateDoc(doc(db, 'competition_entries', entryId), {
          time: deleteField(),
          status: 'registered'
        });
      } else {
        const upper = cleanedTime.toUpperCase();
        await updateDoc(doc(db, 'competition_entries', entryId), {
          time: cleanedTime,
          status: upper === 'DNS' ? 'dns' : 'finished'
        });
      }
      setTimeDrafts(prev => ({ ...prev, [entryId]: cleanedTime }));
      setSavedEntryIds(prev => ({ ...prev, [entryId]: true }));
      window.setTimeout(() => {
        setSavedEntryIds(prev => {
          const next = { ...prev };
          delete next[entryId];
          return next;
        });
      }, 2500);
    } catch (err) {
      console.error('Update time error:', err);
      setErrorEntryIds(prev => ({ ...prev, [entryId]: true }));
      setFeedback({
        type: 'error',
        message: `Gagal menyimpan waktu untuk ${entry.athleteName} (${entry.eventName}): ${err instanceof Error ? err.message : 'Akses ditolak / periksa login admin.'}`,
      });
    } finally {
      setSavingEntryIds(prev => {
        const next = { ...prev };
        delete next[entryId];
        return next;
      });
    }
  };

  const deleteCompetition = (id: string, name: string) => {
    setConfirmDelete({
      id,
      type: 'competition',
      title: name
    });
  };

  const executeDeleteCompetition = async (compId: string) => {
    setLoading(true);
    try {
      // 1. Delete all entries associated with this competition (using filtered query)
      const entriesQuery = query(collection(db, 'competition_entries'), where('competitionId', '==', compId));
      const snapshot = await getDocs(entriesQuery);
      
      if (!snapshot.empty) {
        const entryPromises = snapshot.docs.map(d => deleteDoc(doc(db, 'competition_entries', d.id)));
        await Promise.all(entryPromises);
      }

      // 2. Delete the competition itself
      await deleteDoc(doc(db, 'competitions', compId));
      
      setSelectedComp(null);
      setFeedback({ type: 'success', message: 'Perlombaan berhasil dihapus.' });
    } catch (err) {
      console.error('Delete error:', err);
      setFeedback({ type: 'error', message: 'Gagal menghapus kompetisi: ' + (err instanceof Error ? err.message : 'Unknown error') });
    } finally {
      setLoading(false);
    }
  };

  const deleteEntry = (id: string, name: string) => {
    setConfirmDelete({
      id,
      type: 'entry',
      title: name
    });
  };

  const executeDeleteEntry = async (entryId: string) => {
    try {
      await deleteDoc(doc(db, 'competition_entries', entryId));
      setFeedback({ type: 'success', message: 'Entri atlet berhasil dihapus.' });
    } catch (err) {
      console.error('Delete entry error:', err);
      setFeedback({ type: 'error', message: 'Gagal menghapus entri: ' + (err instanceof Error ? err.message : 'Unknown error') });
    }
  };

  if (loading) {
    return <div className="flex justify-center p-20"><Loader2 className="animate-spin text-brand-blue" /></div>;
  }

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl border text-xs font-semibold ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          <span>{feedback.message}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-current opacity-60 hover:opacity-100 cursor-pointer"
            aria-label="Tutup notifikasi"
          >
            <X size={14} />
          </button>
        </div>
      )}

      <AnimatePresence mode="wait">
        {!selectedComp ? (
          <motion.div 
            key="list"
            initial={{ opacity: 0, x: -20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 20 }}
            className="flex flex-col gap-6"
          >
            <div className="flex flex-wrap justify-between items-center gap-3">
              <h2 className="text-sm font-black uppercase tracking-widest text-slate-800">Daftar Perlombaan</h2>
              {isAdmin && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsManagingCustomEvents(prev => !prev)}
                    className="px-4 py-2 rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-brand-blue hover:text-brand-blue text-xs font-semibold flex items-center gap-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <SlidersHorizontal size={14} /> Nomor Gaya Custom ({customEvents.length})
                  </button>
                  <button 
                    onClick={() => setIsAddingComp(true)}
                    className="btn-primary py-2 px-4 flex items-center gap-2 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Plus size={16} /> Tambah Perlombaan
                  </button>
                </div>
              )}
            </div>

            {isAdmin && isManagingCustomEvents && (
              <motion.div
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                className="bg-white border border-slate-200 rounded-2xl p-6 space-y-5"
              >
                <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">Kelola Nomor Gaya Custom</h3>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Tambahkan nomor lomba di luar daftar standar (contoh: 100M gaya bebas, 200M gaya ganti, 4x25M estafet). Nomor yang disimpan otomatis tersedia di semua event, Best Time, dan Time Record.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsManagingCustomEvents(false)}
                    className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
                    aria-label="Tutup panel"
                  >
                    <X size={16} />
                  </button>
                </div>

                <div className="space-y-3">
                  <div className="flex flex-wrap gap-1.5 items-center">
                    <span className="text-[11px] font-semibold text-slate-400 mr-1">Jarak:</span>
                    {CUSTOM_DISTANCES.map(dist => (
                      <button
                        key={dist}
                        type="button"
                        onClick={() => handleComposeCustom(dist, selectedStyle)}
                        className={`px-2.5 py-1 rounded-md border text-[11px] font-semibold tabular-nums transition-colors cursor-pointer ${
                          selectedDistance === dist
                            ? 'bg-brand-blue text-white border-brand-blue'
                            : 'bg-white text-slate-600 border-slate-200 hover:border-brand-blue'
                        }`}
                      >
                        {dist}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-1.5 items-center">
                    <span className="text-[11px] font-semibold text-slate-400 mr-1">Gaya:</span>
                    {CUSTOM_STYLES.map(style => (
                      <button
                        key={style}
                        type="button"
                        onClick={() => handleComposeCustom(selectedDistance, style)}
                        className={`px-2.5 py-1 rounded-md border text-[11px] font-semibold capitalize transition-colors cursor-pointer ${
                          selectedStyle === style
                            ? 'bg-brand-blue text-white border-brand-blue'
                            : 'bg-white text-slate-600 border-slate-200 hover:border-brand-blue'
                        }`}
                      >
                        {style}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2 pt-1">
                    <input
                      type="text"
                      value={customEventInput}
                      onChange={e => setCustomEventInput(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddCustomEvent(false);
                        }
                      }}
                      placeholder="Ketik nomor gaya custom, mis: 100M gaya ganti"
                      maxLength={100}
                      className="flex-1 px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-800 outline-none focus:border-brand-blue"
                    />
                    <button
                      type="button"
                      disabled={savingCustomEvent || !customEventInput.trim()}
                      onClick={() => handleAddCustomEvent(false)}
                      className="bg-brand-blue text-white px-5 py-2 rounded-lg text-xs font-semibold hover:bg-brand-navy transition-colors disabled:opacity-40 whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {savingCustomEvent ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
                      Simpan Nomor
                    </button>
                  </div>
                </div>

                <div className="border-t border-slate-100 pt-4">
                  <div className="text-[11px] font-semibold text-slate-500 mb-2">
                    Daftar Nomor Custom Tersimpan ({customEvents.length})
                  </div>
                  {customEvents.length === 0 ? (
                    <p className="text-xs text-slate-400">Belum ada nomor gaya custom tersimpan.</p>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {customEvents.map(ev => (
                        <div
                          key={ev.id}
                          className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50/70"
                        >
                          <span className="text-xs font-semibold text-slate-700 truncate">{ev.name}</span>
                          {ev.id && (
                            <button
                              type="button"
                              onClick={() => setConfirmDelete({ id: ev.id!, type: 'custom_event', title: ev.name })}
                              className="text-slate-400 hover:text-red-600 p-1 rounded cursor-pointer"
                              title={`Hapus ${ev.name}`}
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </motion.div>
            )}

            {isAddingComp && (
              <motion.div 
                initial={{ opacity: 0, y: -10 }}
                animate={{ opacity: 1, y: 0 }}
                className="card border-2 border-brand-blue/20 bg-white"
              >
                <form onSubmit={addCompetition} className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="space-y-1">
                    <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Nama Perlombaan</label>
                    <input required name="name" placeholder="Contoh: Jakarta Open 2024" className="w-full p-2 bg-slate-50 border border-slate-200 rounded text-sm text-slate-800 outline-none focus:border-brand-blue" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Tanggal</label>
                    <input required name="date" type="date" className="w-full p-2 bg-slate-50 border border-slate-200 rounded text-sm text-slate-800 outline-none focus:border-brand-blue" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-black uppercase tracking-widest text-slate-400">Lokasi</label>
                    <input name="location" placeholder="Contoh: Kolam Renang Senayan" className="w-full p-2 bg-slate-50 border border-slate-200 rounded text-sm text-slate-800 outline-none focus:border-brand-blue" />
                  </div>
                  <div className="md:col-span-3 flex justify-end gap-3 pt-2">
                    <button type="button" onClick={() => setIsAddingComp(false)} className="text-[10px] font-black uppercase text-slate-400 hover:text-slate-600 transition-colors">Batal</button>
                    <button className="bg-brand-blue text-white px-6 py-2 rounded-lg font-bold text-[10px] uppercase tracking-widest hover:bg-brand-navy active:scale-95 transition-all">Simpan Perlombaan</button>
                  </div>
                </form>
              </motion.div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {competitions.map(comp => (
                <div 
                  key={comp.id} 
                  onClick={() => setSelectedComp(comp)}
                  className="card group hover:border-brand-blue cursor-pointer transition-all border-none bg-white shadow-lg overflow-hidden flex flex-col p-0"
                >
                  <div className="h-2 bg-brand-blue group-hover:h-3 transition-all"></div>
                  <div className="p-6 flex flex-col flex-grow">
                    <div className="flex justify-between items-start mb-6">
                      <div className="bg-slate-50 p-2.5 rounded-xl text-brand-blue group-hover:bg-brand-blue group-hover:text-white transition-all shadow-sm">
                        <Trophy size={20} />
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`text-[9px] font-black uppercase tracking-widest px-3 py-1.5 rounded-full border shadow-sm ${
                          comp.status === 'completed' ? 'bg-slate-50 text-slate-400 border-slate-100' : 'bg-green-50 text-green-600 border-green-100'
                        }`}>
                          {comp.status}
                        </span>
                        {isAdmin && (
                          <button 
                            onClick={(e) => {
                              e.stopPropagation();
                              deleteCompetition(comp.id!, comp.name);
                            }}
                            className="p-1.5 rounded-full bg-red-50 text-red-500 opacity-0 group-hover:opacity-100 transition-all hover:bg-red-500 hover:text-white cursor-pointer"
                            title="Hapus Perlombaan"
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    </div>
                    <h3 className="font-black text-slate-800 text-lg group-hover:text-brand-blue transition-colors uppercase tracking-tight leading-tight mb-2">{comp.name}</h3>
                    <div className="mt-auto pt-4 border-t border-slate-50 flex items-end justify-between gap-2">
                      <div className="space-y-2 min-w-0">
                        <div className="flex items-center gap-2 text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                          <Calendar size={12} className="text-slate-300 shrink-0" /> {comp.date}
                        </div>
                        <div className="flex items-center gap-2 text-[10px] font-bold text-slate-400 uppercase tracking-widest truncate">
                          <div className="w-3 h-3 bg-slate-100 rounded-full flex items-center justify-center text-[8px] font-black italic text-slate-400 shrink-0">@</div> {comp.location || '-'}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={downloadingCompId === comp.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDownloadTemplate(comp);
                        }}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 text-[10px] font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                        title="Unduh Template Pendaftaran Excel"
                      >
                        {downloadingCompId === comp.id ? (
                          <Loader2 size={12} className="animate-spin" />
                        ) : (
                          <FileSpreadsheet size={12} />
                        )}
                        Excel
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </motion.div>
        ) : (
          <motion.div 
            key="detail"
            initial={{ opacity: 0, x: 20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -20 }}
            className="flex flex-col gap-6"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button 
                onClick={() => {
                  setSelectedComp(null);
                  setStrokeFilter('All');
                  setExactEventFilter('All');
                }}
                className="flex items-center gap-2 text-[10px] font-black uppercase tracking-widest text-slate-400 hover:text-brand-blue transition-colors cursor-pointer"
              >
                <ArrowLeft size={14} /> Kembali
              </button>
              <h2 className="text-sm font-black uppercase tracking-widest text-slate-800">{selectedComp.name}</h2>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={downloadingCompId === selectedComp.id}
                  onClick={() => handleDownloadTemplate(selectedComp, entries)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  {downloadingCompId === selectedComp.id ? (
                    <Loader2 size={14} className="animate-spin" />
                  ) : (
                    <FileSpreadsheet size={14} />
                  )}
                  Template Excel
                </button>
                {isAdmin && (
                  <>
                    <input
                      ref={uploadInputRef}
                      type="file"
                      accept=".xlsx,.xls,.csv"
                      onChange={handleUploadFileChange}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={parsingUpload}
                      onClick={() => uploadInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white text-slate-700 hover:border-brand-blue hover:text-brand-blue text-xs font-bold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      {parsingUpload ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <Upload size={14} />
                      )}
                      Upload Excel
                    </button>
                    <button 
                      onClick={() => deleteCompetition(selectedComp.id!, selectedComp.name)}
                      className="p-2 rounded-lg text-slate-300 hover:text-red-500 hover:bg-red-50 transition-all cursor-pointer"
                      title="Hapus Kompetisi"
                    >
                      <Trash2 size={16} />
                    </button>
                    <button 
                      onClick={() => setIsAddingEntry(true)}
                      className="bg-brand-blue text-white rounded-lg text-xs font-bold py-2 px-4 flex items-center gap-2 hover:bg-brand-navy transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-sm"
                    >
                      <Plus size={16} /> Tambah Atlet & Nomor
                    </button>
                  </>
                )}
              </div>
            </div>

            {isAddingEntry && (
              <motion.div 
                initial={{ opacity: 0, y: -10 }}
                animate={{ opacity: 1, y: 0 }}
                className="card border-2 border-brand-blue/20 bg-white"
              >
                <form onSubmit={addEntry} className="space-y-6">
                  <div className="space-y-3">
                    <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                      <label className="text-[10px] font-black uppercase tracking-[0.2em] text-slate-400">1. Pilih Atlet ({selectedAthletes.length})</label>
                      <input 
                        type="text" 
                        placeholder="Cari nama..." 
                        value={athleteSearch}
                        onChange={(e) => setAthleteSearch(e.target.value)}
                        className="text-[10px] p-1 border-b border-slate-200 outline-none focus:border-brand-blue font-bold uppercase tracking-widest bg-transparent"
                      />
                    </div>
                    <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-2 max-h-[200px] overflow-y-auto p-2 bg-slate-50/50 rounded-lg">
                      {athletes.filter(a => a.fullName.toLowerCase().includes(athleteSearch.toLowerCase())).map(a => (
                        <label key={a.id} className={`flex items-center gap-2 p-2 rounded border cursor-pointer transition-all ${
                          selectedAthletes.includes(a.fullName) ? 'bg-brand-blue/10 border-brand-blue' : 'bg-white border-slate-100 hover:border-slate-300'
                        }`}>
                          <input 
                            type="checkbox"
                            className="hidden"
                            checked={selectedAthletes.includes(a.fullName)}
                            onChange={(e) => {
                              if (e.target.checked) setSelectedAthletes([...selectedAthletes, a.fullName]);
                              else setSelectedAthletes(selectedAthletes.filter(name => name !== a.fullName));
                            }}
                          />
                          <span className={`text-[10px] font-bold uppercase tracking-tight truncate ${
                            selectedAthletes.includes(a.fullName) ? 'text-brand-blue' : 'text-slate-600'
                          }`}>{a.fullName}</span>
                        </label>
                      ))}
                    </div>
                  </div>

                  {selectedAthletes.length > 0 && (
                    <motion.div 
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      className="space-y-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                        <label className="text-[10px] font-black uppercase tracking-[0.2em] text-slate-400">
                          2. Pilih Nomor Lomba ({selectedEvents.length})
                        </label>
                        <span className="text-[11px] text-slate-400">
                          {SWIMMING_EVENTS.length} standar · {availableEvents.length - SWIMMING_EVENTS.length} custom
                        </span>
                      </div>

                      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2 p-2 bg-slate-50/50 rounded-lg">
                        {availableEvents.map(ev => {
                          const norm = normalizeEventName(ev);
                          const isCustom = !defaultEventNorms.has(norm);
                          const savedCustom = customEventByNorm.get(norm);
                          const isChecked = selectedEvents.includes(ev);
                          return (
                            <div
                              key={ev}
                              className={`flex items-center justify-between gap-1 rounded border transition-all ${
                                isChecked ? 'bg-brand-blue/10 border-brand-blue' : 'bg-white border-slate-200 hover:border-slate-300'
                              }`}
                            >
                              <label className="flex items-center gap-2 p-2 flex-1 min-w-0 cursor-pointer">
                                <input 
                                  type="checkbox"
                                  className="hidden"
                                  checked={isChecked}
                                  onChange={(e) => {
                                    if (e.target.checked) setSelectedEvents([...selectedEvents, ev]);
                                    else setSelectedEvents(selectedEvents.filter(name => name !== ev));
                                  }}
                                />
                                <span className={`w-3.5 h-3.5 rounded-sm border flex items-center justify-center shrink-0 ${
                                  isChecked ? 'bg-brand-blue border-brand-blue text-white' : 'border-slate-300 bg-white'
                                }`}>
                                  {isChecked && <Check size={10} strokeWidth={3} />}
                                </span>
                                <span className={`text-[10px] font-bold uppercase tracking-tight truncate ${
                                  isChecked ? 'text-brand-blue' : 'text-slate-600'
                                }`}>
                                  {ev}
                                </span>
                              </label>
                              {isCustom && savedCustom?.id && isAdmin && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setConfirmDelete({ id: savedCustom.id!, type: 'custom_event', title: savedCustom.name });
                                  }}
                                  className="p-1.5 mr-1 text-slate-300 hover:text-red-500 transition-colors cursor-pointer shrink-0"
                                  title={`Hapus nomor custom ${savedCustom.name}`}
                                >
                                  <X size={12} />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {isAdmin && (
                        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/60 p-4 space-y-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-bold text-slate-700">
                              + Tambah Nomor Gaya Custom
                            </span>
                            <span className="text-[11px] text-slate-400">Otomatis tersimpan & terpilih</span>
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {CUSTOM_DISTANCES.slice(0, 7).map(dist => (
                              <button
                                key={dist}
                                type="button"
                                onClick={() => handleComposeCustom(dist, selectedStyle)}
                                className={`px-2 py-1 rounded border text-[11px] font-semibold tabular-nums cursor-pointer transition-colors ${
                                  selectedDistance === dist
                                    ? 'bg-brand-blue text-white border-brand-blue'
                                    : 'bg-white text-slate-600 border-slate-200 hover:border-brand-blue'
                                }`}
                              >
                                {dist}
                              </button>
                            ))}
                            {['gaya bebas', 'gaya dada', 'gaya Punggung', 'gaya Kupu', 'gaya ganti', 'estafet'].map(style => (
                              <button
                                key={style}
                                type="button"
                                onClick={() => handleComposeCustom(selectedDistance, style)}
                                className={`px-2 py-1 rounded border text-[11px] font-semibold capitalize cursor-pointer transition-colors ${
                                  selectedStyle === style
                                    ? 'bg-slate-800 text-white border-slate-800'
                                    : 'bg-white text-slate-600 border-slate-200 hover:border-slate-500'
                                }`}
                              >
                                {style}
                              </button>
                            ))}
                          </div>
                          <div className="flex flex-col sm:flex-row gap-2">
                            <input
                              type="text"
                              value={customEventInput}
                              onChange={e => setCustomEventInput(e.target.value)}
                              onKeyDown={e => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleAddCustomEvent(true);
                                }
                              }}
                              placeholder="Contoh: 100M gaya bebas atau 200M gaya ganti"
                              maxLength={100}
                              className="flex-1 px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs text-slate-800 outline-none focus:border-brand-blue"
                            />
                            <button
                              type="button"
                              disabled={savingCustomEvent || !customEventInput.trim()}
                              onClick={() => handleAddCustomEvent(true)}
                              className="px-4 py-2 rounded-lg bg-slate-900 text-white text-xs font-semibold hover:bg-brand-blue transition-colors disabled:opacity-40 whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                            >
                              {savingCustomEvent ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
                              Tambah & Pilih
                            </button>
                          </div>
                        </div>
                      )}
                    </motion.div>
                  )}

                  <div className="flex justify-end gap-3 pt-4 border-t border-slate-100">
                    <button 
                      type="button" 
                      onClick={() => {
                        setIsAddingEntry(false);
                        setSelectedAthletes([]);
                        setSelectedEvents([]);
                      }} 
                      className="text-[10px] font-black uppercase text-slate-400 hover:text-slate-600 transition-colors"
                    >
                      Batal
                    </button>
                    <button 
                      disabled={selectedAthletes.length === 0 || selectedEvents.length === 0}
                      className="bg-brand-blue text-white px-8 py-2.5 rounded-lg font-bold text-[10px] uppercase tracking-widest hover:bg-brand-navy active:scale-95 transition-all disabled:opacity-30 disabled:pointer-events-none"
                    >
                      Daftarkan {selectedAthletes.length > 0 && selectedEvents.length > 0 ? (selectedAthletes.length * selectedEvents.length) : ''} Entri
                    </button>
                  </div>
                </form>
              </motion.div>
            )}

            {!isAdmin && (
              <div className="px-4 py-3 rounded-xl border border-amber-200 bg-amber-50 text-amber-800 text-xs font-semibold">
                Mode baca saja — silakan klik <strong>Admin Login</strong> di bagian atas menggunakan akun admin untuk menginput atau mengubah catatan waktu.
              </div>
            )}

            {/* Filter Gaya Upbar */}
            <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex items-center gap-2 overflow-x-auto pb-1 lg:pb-0">
                <span className="text-[10px] font-black uppercase tracking-widest text-slate-400 whitespace-nowrap shrink-0 mr-1">
                  Filter Gaya
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setStrokeFilter('All');
                    setExactEventFilter('All');
                  }}
                  className={`px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wider border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    strokeFilter === 'All' && exactEventFilter === 'All'
                      ? 'bg-brand-blue text-white border-brand-blue'
                      : 'bg-slate-50 text-slate-600 border-slate-200 hover:border-brand-blue hover:text-brand-blue'
                  }`}
                >
                  Semua
                </button>
                {strokeFilterOptions.map(stroke => (
                  <button
                    key={stroke}
                    type="button"
                    onClick={() => {
                      setStrokeFilter(stroke);
                      setExactEventFilter('All');
                    }}
                    className={`px-3 py-1.5 rounded-lg text-[10px] font-bold uppercase tracking-wider border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      strokeFilter === stroke
                        ? 'bg-brand-blue text-white border-brand-blue'
                        : 'bg-white text-slate-600 border-slate-200 hover:border-brand-blue hover:text-brand-blue'
                    }`}
                  >
                    {stroke}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2.5 shrink-0">
                <select
                  value={exactEventFilter}
                  onChange={(e) => {
                    setExactEventFilter(e.target.value);
                    if (e.target.value !== 'All') setStrokeFilter('All');
                  }}
                  aria-label="Filter nomor gaya spesifik"
                  className="px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 outline-none focus:border-brand-blue max-w-[220px]"
                >
                  <option value="All">Semua Nomor Gaya</option>
                  {availableEvents.map(ev => (
                    <option key={ev} value={ev}>{ev}</option>
                  ))}
                </select>
                <span className="text-[11px] font-semibold text-slate-500 tabular-nums whitespace-nowrap">
                  {filteredEntries.length} / {entries.length} entri
                </span>
                {(strokeFilter !== 'All' || exactEventFilter !== 'All') && (
                  <button
                    type="button"
                    onClick={() => {
                      setStrokeFilter('All');
                      setExactEventFilter('All');
                    }}
                    className="text-[11px] font-semibold text-brand-blue hover:text-brand-navy whitespace-nowrap cursor-pointer"
                  >
                    Reset
                  </button>
                )}
              </div>
            </div>

            <div className="card p-0 overflow-hidden overflow-x-auto">
              <table className="w-full text-left">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-100">
                    <th className="py-4 px-6 text-[10px] uppercase font-black tracking-widest text-slate-400">Athlete</th>
                    <th className="py-4 px-6 text-[10px] uppercase font-black tracking-widest text-slate-400">Event</th>
                    <th className="py-4 px-6 text-[10px] uppercase font-black tracking-widest text-slate-400">Record Time</th>
                    {isAdmin && <th className="py-4 px-6 text-[10px] uppercase font-black tracking-widest text-slate-400 text-right">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredEntries
                    .map(entry => {
                      const entryId = entry.id!;
                      const draftValue = entryId in timeDrafts ? timeDrafts[entryId] : (entry.time || '');
                      const savedValue = entry.time || '';
                      const isDirty = draftValue.trim() !== savedValue.trim();
                      const isSaving = Boolean(savingEntryIds[entryId]);
                      const isSaved = Boolean(savedEntryIds[entryId]);
                      const hasError = Boolean(errorEntryIds[entryId]);

                      return (
                        <tr key={entryId} className={`group hover:bg-slate-50/50 transition-all ${entry.time ? 'bg-green-50/30' : ''}`}>
                          <td className="py-4 px-6 font-bold text-slate-700 uppercase tracking-tight">{entry.athleteName}</td>
                          <td className="py-4 px-6 text-xs font-bold text-brand-blue uppercase tracking-widest">{entry.eventName}</td>
                          <td className="py-4 px-6">
                            {isAdmin ? (
                              <div className="flex items-center gap-2">
                                <input
                                  type="text"
                                  value={draftValue}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setTimeDrafts(prev => ({ ...prev, [entryId]: val }));
                                    if (hasError) {
                                      setErrorEntryIds(prev => ({ ...prev, [entryId]: false }));
                                    }
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      updateTime(entryId, draftValue);
                                    }
                                  }}
                                  onBlur={() => {
                                    if (isDirty && !isSaving) {
                                      updateTime(entryId, draftValue);
                                    }
                                  }}
                                  placeholder="00:00.00"
                                  disabled={isSaving}
                                  aria-label={`Catatan waktu ${entry.athleteName} - ${entry.eventName}`}
                                  className={`w-28 px-2.5 py-2 text-xs font-black tabular-nums border rounded-md outline-none shadow-sm transition-all bg-white ${
                                    hasError
                                      ? 'border-red-500 ring-2 ring-red-100'
                                      : isDirty
                                        ? 'border-brand-blue ring-2 ring-brand-blue/15'
                                        : entry.time
                                          ? 'border-green-500 ring-1 ring-green-100'
                                          : 'border-slate-300 focus:border-brand-blue'
                                  }`}
                                />
                                {isDirty && (
                                  <button
                                    type="button"
                                    disabled={isSaving}
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => updateTime(entryId, draftValue)}
                                    className="px-2.5 py-2 rounded-md bg-brand-blue text-white text-[10px] font-bold uppercase tracking-wider hover:bg-brand-navy disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                                  >
                                    {isSaving ? <Loader2 size={12} className="animate-spin" /> : 'Simpan'}
                                  </button>
                                )}
                                {!isDirty && isSaving && (
                                  <Loader2 size={14} className="animate-spin text-brand-blue shrink-0" />
                                )}
                                {!isDirty && !isSaving && isSaved && (
                                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700 whitespace-nowrap">
                                    <Check size={12} /> Tersimpan
                                  </span>
                                )}
                              </div>
                            ) : (
                              <span className={`text-xs font-black tabular-nums ${entry.time ? 'text-slate-800' : 'text-slate-400 font-semibold'}`}>
                                {entry.time || 'Belum tercatat'}
                              </span>
                            )}
                          </td>
                          {isAdmin && (
                            <td className="py-4 px-6 text-right">
                              <button 
                                onClick={(e) => {
                                  e.stopPropagation();
                                  deleteEntry(entryId, `${entry.athleteName} - ${entry.eventName}`);
                                }}
                                className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-red-500 transition-all active:scale-90 shadow-sm hover:shadow-md cursor-pointer"
                                title="Hapus Entri"
                              >
                                <Trash2 size={16} />
                              </button>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  {entries.length === 0 ? (
                    <tr>
                      <td colSpan={isAdmin ? 4 : 3} className="py-20 text-center text-[10px] font-black uppercase text-slate-300 tracking-[0.2em]">Belum ada atlet terdaftar</td>
                    </tr>
                  ) : filteredEntries.length === 0 ? (
                    <tr>
                      <td colSpan={isAdmin ? 4 : 3} className="py-16 text-center text-xs font-semibold text-slate-400">
                        Tidak ada entri yang cocok dengan filter gaya atau kelompok umur saat ini.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {uploadPreview && (
        <div className="fixed inset-0 bg-brand-navy/60 backdrop-blur-sm z-[110] flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-3xl max-h-[85vh] overflow-hidden shadow-2xl flex flex-col">
            <div className="px-6 py-5 border-b border-slate-200 flex items-start justify-between gap-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">Pratinjau Upload Template Excel</h3>
                <p className="text-xs text-slate-500 mt-1">
                  File: <span className="font-semibold text-slate-700">{uploadPreview.fileName}</span> · Sheet: <span className="font-semibold text-slate-700">{uploadPreview.sheetName}</span>
                </p>
              </div>
              <button
                type="button"
                disabled={importingUpload}
                onClick={() => setUploadPreview(null)}
                className="p-1 text-slate-400 hover:text-slate-600 cursor-pointer disabled:opacity-40"
                aria-label="Tutup pratinjau"
              >
                <X size={18} />
              </button>
            </div>

            {(() => {
              const readyCount = uploadPreview.entries.filter(item => !skipDuplicates || !item.isDuplicate).length;
              const dupCount = uploadPreview.entries.filter(item => item.isDuplicate).length;
              return (
                <>
                  <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 space-y-3">
                    <div className="grid grid-cols-3 gap-4 text-left">
                      <div>
                        <div className="text-[11px] font-semibold text-slate-500">Siap Diimport</div>
                        <div className="text-xl font-bold text-brand-blue tabular-nums">{readyCount} entri</div>
                      </div>
                      <div>
                        <div className="text-[11px] font-semibold text-slate-500">Duplikat Terdeteksi</div>
                        <div className="text-xl font-bold text-amber-700 tabular-nums">{dupCount} entri</div>
                      </div>
                      <div>
                        <div className="text-[11px] font-semibold text-slate-500">Baris Tanpa Gaya</div>
                        <div className="text-xl font-bold text-slate-600 tabular-nums">{uploadPreview.skippedRowsCount} baris</div>
                      </div>
                    </div>

                    <div className="flex flex-wrap gap-x-6 gap-y-2 pt-1">
                      <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={skipDuplicates}
                          onChange={e => setSkipDuplicates(e.target.checked)}
                          className="rounded border-slate-300 text-brand-blue focus:ring-brand-blue"
                        />
                        Lewati entri yang sudah terdaftar (duplikat)
                      </label>
                      {uploadPreview.newCustomEvents.length > 0 && (
                        <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={saveNewCustomEvents}
                            onChange={e => setSaveNewCustomEvents(e.target.checked)}
                            className="rounded border-slate-300 text-brand-blue focus:ring-brand-blue"
                          />
                          Simpan {uploadPreview.newCustomEvents.length} nomor gaya baru ke Nomor Gaya Custom
                        </label>
                      )}
                    </div>

                    {uploadPreview.newCustomEvents.length > 0 && (
                      <div className="text-xs text-slate-600">
                        Nomor gaya baru: <span className="font-semibold text-brand-blue">{uploadPreview.newCustomEvents.join(', ')}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex-1 overflow-auto">
                    <table className="w-full text-left border-collapse">
                      <thead className="sticky top-0 bg-white border-b border-slate-200 z-10">
                        <tr className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                          <th className="py-2.5 px-6">Nama Atlet</th>
                          <th className="py-2.5 px-4">Gender / KU</th>
                          <th className="py-2.5 px-4">Nomor Gaya</th>
                          <th className="py-2.5 px-4 text-right">Seed Time</th>
                          <th className="py-2.5 px-6">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 text-xs">
                        {uploadPreview.entries.slice(0, 150).map((item, idx) => (
                          <tr
                            key={`${item.athleteName}-${item.eventName}-${idx}`}
                            className={item.isDuplicate && skipDuplicates ? 'opacity-45 bg-slate-50' : ''}
                          >
                            <td className="py-2.5 px-6 font-semibold text-slate-800">{item.athleteName}</td>
                            <td className="py-2.5 px-4 text-slate-500 whitespace-nowrap tabular-nums">
                              {item.gender === 'Male' ? 'L' : 'P'} · KU {item.ku}
                            </td>
                            <td className="py-2.5 px-4 font-semibold text-brand-blue">{item.eventName}</td>
                            <td className="py-2.5 px-4 text-right font-semibold tabular-nums text-slate-700">
                              {item.time || '—'}
                            </td>
                            <td className="py-2.5 px-6 whitespace-nowrap">
                              {item.isDuplicate ? (
                                <span className="text-amber-700 font-semibold">
                                  {skipDuplicates ? 'Dilewati (Duplikat)' : 'Duplikat'}
                                </span>
                              ) : item.isNewCustomEvent ? (
                                <span className="text-brand-blue font-semibold">Siap · Gaya Baru</span>
                              ) : (
                                <span className="text-emerald-700 font-semibold">Siap</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {uploadPreview.entries.length > 150 && (
                      <div className="px-6 py-3 text-xs text-slate-500 border-t border-slate-100 bg-slate-50">
                        Menampilkan 150 dari {uploadPreview.entries.length} entri. Semua entri tetap akan diproses saat import.
                      </div>
                    )}
                  </div>

                  <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-3">
                    <button
                      type="button"
                      disabled={importingUpload}
                      onClick={() => setUploadPreview(null)}
                      className="px-4 py-2 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-200/70 transition-colors cursor-pointer disabled:opacity-40"
                    >
                      Batal
                    </button>
                    <button
                      type="button"
                      disabled={importingUpload || readyCount === 0}
                      onClick={handleConfirmUploadImport}
                      className="px-5 py-2 rounded-lg bg-brand-blue text-white text-xs font-bold hover:bg-brand-navy transition-colors disabled:opacity-40 inline-flex items-center gap-2 cursor-pointer"
                    >
                      {importingUpload && <Loader2 size={14} className="animate-spin" />}
                      Import {readyCount} Entri
                    </button>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {confirmDelete && (
        <div className="fixed inset-0 bg-brand-navy/60 backdrop-blur-sm z-[110] flex items-center justify-center p-4">
          <div className="bg-white rounded-[2rem] w-full max-w-md overflow-hidden shadow-2xl">
            <div className="p-8 pb-4 flex flex-col items-center text-center">
              <div className="w-16 h-16 rounded-full bg-red-50 flex items-center justify-center mb-4 text-red-500">
                <Trash2 size={28} />
              </div>
              <h3 className="text-lg font-black text-slate-800 uppercase tracking-tight">Konfirmasi Hapus</h3>
              <p className="text-slate-500 text-xs font-semibold mt-2 leading-relaxed">
                Apakah Anda yakin ingin menghapus{' '}
                {confirmDelete.type === 'competition'
                  ? 'kompetisi'
                  : confirmDelete.type === 'custom_event'
                    ? 'nomor gaya custom'
                    : 'entri'}{' '}
                <strong className="text-slate-800">"{confirmDelete.title}"</strong>?
                {confirmDelete.type === 'competition' && ' Semua entri atlet di dalam kompetisi ini juga akan dihapus permanen.'}
                {confirmDelete.type === 'custom_event' && ' Catatan waktu historis yang sudah tercatat di event sebelumnya tetap aman tersimpan.'}
              </p>
            </div>
            <div className="p-6 bg-slate-50 border-t border-slate-100 flex gap-3 justify-end">
              <button 
                type="button" 
                onClick={() => setConfirmDelete(null)} 
                className="px-6 py-3 rounded-xl font-black uppercase text-[10px] tracking-widest text-slate-400 hover:bg-slate-100 transition-all cursor-pointer"
              >
                Batal
              </button>
              <button 
                onClick={async () => {
                  const { id, type, title } = confirmDelete;
                  setConfirmDelete(null);
                  if (type === 'competition') {
                    await executeDeleteCompetition(id);
                  } else if (type === 'custom_event') {
                    await executeDeleteCustomEvent(id, title);
                  } else {
                    await executeDeleteEntry(id);
                  }
                }}
                className="bg-red-500 text-white px-8 py-3 rounded-xl font-black uppercase text-[10px] tracking-widest hover:bg-red-600 shadow-md transition-all active:scale-95 cursor-pointer"
              >
                Ya, Hapus
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
