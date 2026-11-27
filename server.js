require('dotenv').config();
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const FormData = require('form-data');
const fetch = require('node-fetch');

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 25 * 1024 * 1024 } });

app.use(cors());
app.use(express.json());

// Hindi Devanagari -> Hinglish (Roman) converter
function hindiToHinglish(text) {
  if (!text) return '';
  const map = {
    'क': 'k', 'ख': 'kh', 'ग': 'g', 'घ': 'gh', 'ङ': 'n',
    'च': 'ch', 'छ': 'chh', 'ज': 'j', 'झ': 'jh', 'ञ': 'n',
    'ट': 't', 'ठ': 'th', 'ड': 'd', 'ढ': 'dh', 'ण': 'n',
    'त': 't', 'थ': 'th', 'द': 'd', 'ध': 'dh', 'न': 'n',
    'प': 'p', 'फ': 'ph', 'ब': 'b', 'भ': 'bh', 'म': 'm',
    'य': 'y', 'र': 'r', 'ल': 'l', 'व': 'v', 'श': 'sh',
    'ष': 'sh', 'स': 's', 'ह': 'h',
    'क़': 'q', 'ख़': 'kh', 'ग़': 'gh', 'ज़': 'z', 'ड़': 'r', 'ढ़': 'rh', 'फ़': 'f',
    'अ': 'a', 'आ': 'aa', 'इ': 'i', 'ई': 'ee', 'उ': 'u', 'ऊ': 'oo',
    'ए': 'e', 'ऐ': 'ai', 'ओ': 'o', 'औ': 'au', 'ऋ': 'ri',
    'ा': 'a', 'ि': 'i', 'ी': 'ee', 'ु': 'u', 'ू': 'oo',
    'े': 'e', 'ै': 'ai', 'ो': 'o', 'ौ': 'au', 'ृ': 'ri',
    'ं': 'n', 'ँ': 'n', 'ः': 'h', '्': '',
    '०': '0', '१': '1', '२': '2', '३': '3', '४': '4',
    '५': '5', '६': '6', '७': '7', '८': '8', '९': '9'
  };
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const two = text.slice(i, i + 2);
    if (map[two]) {
      out += map[two];
      i++;
    } else if (map[text[i]]) {
      out += map[text[i]];
    } else {
      out += text[i];
    }
  }
  return out.replace(/\s+/g, ' ').trim();
}

// Build hook strictly from spoken text of the clip
function buildHookFromTranscript(text) {
  const clean = (text || '')
    .replace(/\b(in\s+)?roman\s+english\b/gi, '')
    .replace(/\bhinglish\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  return clean.split(' ').filter(Boolean).slice(0, 5).join(' ');
}

app.get('/health', (req, res) => {
  res.json({ ok: true, service: 'ClipStudio Pro Backend' });
});

// POST /api/transcribe-clip
// Expects multipart form-data: audio (WAV/WEBM), lang (hinglish|hindi|bengali|english), trimStart, trimEnd
app.post('/api/transcribe-clip', upload.single('audio'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Audio file is required' });
    }
    if (!process.env.GROQ_API_KEY) {
      return res.status(500).json({ error: 'GROQ_API_KEY missing in .env' });
    }

    const lang = (req.body.lang || 'hinglish').toLowerCase();
    const trimStart = Number(req.body.trimStart || 0);
    const trimEnd = Math.max(trimStart + 1, Number(req.body.trimEnd || trimStart + 15));

    const form = new FormData();
    form.append('file', req.file.buffer, { filename: 'clip.wav', contentType: 'audio/wav' });
    form.append('model', 'whisper-large-v3');
    form.append('response_format', 'verbose_json');
    form.append('timestamp_granularities[]', 'word');

    if (lang === 'english') form.append('language', 'en');
    else if (lang === 'hindi' || lang === 'hinglish') form.append('language', 'hi');
    else if (lang === 'bengali') form.append('language', 'bn');

    const groqResp = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
        ...form.getHeaders()
      },
      body: form
    });

    const data = await groqResp.json();
    if (!groqResp.ok) {
      return res.status(groqResp.status).json({ error: data.error?.message || 'Transcription failed' });
    }

    let transcript = (data.text || '')
      .replace(/\b(in\s+)?roman\s+english\b/gi, '')
      .replace(/\bhinglish\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (lang === 'hinglish' && transcript) {
      transcript = hindiToHinglish(transcript);
    }

    let words = [];
    if (Array.isArray(data.words) && data.words.length > 0) {
      words = data.words.map((w, idx, arr) => {
        let wStr = (w.word || '').trim();
        if (lang === 'hinglish') wStr = hindiToHinglish(wStr);
        const start = Math.max(trimStart, trimStart + Number(w.start || 0));
        const nextStart = arr[idx + 1] ? (trimStart + Number(arr[idx + 1].start || 0)) : trimEnd;
        const end = Math.min(trimEnd, Math.max(start + 0.12, w.end ? (trimStart + Number(w.end)) : nextStart));
        return { word: wStr, start, end };
      }).filter(item => item.word);
    } else if (transcript) {
      const list = transcript.split(/\s+/).filter(Boolean);
      const step = (trimEnd - trimStart) / list.length;
      words = list.map((word, i) => ({
        word,
        start: trimStart + i * step,
        end: Math.min(trimEnd, trimStart + (i + 1) * step)
      }));
    }

    const hook = buildHookFromTranscript(transcript);
    res.json({ transcript, words, hook });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Server error' });
  }
});

// Placeholder routes for Phase 2 & 3 (YouTube & Instagram)
app.get('/api/auth/youtube', (req, res) => {
  res.json({ message: 'YouTube OAuth route ready to connect Google Cloud credentials.' });
});

app.get('/api/auth/instagram', (req, res) => {
  res.json({ message: 'Instagram OAuth route ready to connect Meta App credentials.' });
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => {
  console.log(`ClipStudio Pro backend running on http://localhost:${PORT}`);
});