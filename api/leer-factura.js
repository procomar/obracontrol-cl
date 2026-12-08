// Lee una factura (foto o PDF) con IA (Gemini) y devuelve los datos en JSON.
// Requiere la variable de entorno GEMINI_API_KEY en Vercel.
const SUPABASE_URL = 'https://qezgltwpgsghoixxepks.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_XdVgRqBqvn-KUdgsrV3ZSw_ICRyApZA';
const MODELS = [process.env.GEMINI_MODEL, 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-flash-lite-latest', 'gemini-flash-latest', 'gemini-2.5-flash-lite'].filter(Boolean);

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Método no permitido' });
  try {
    // Solo usuarios con sesión en ObraControl pueden usar la IA
    const auth = req.headers.authorization || '';
    if (!auth.startsWith('Bearer ')) return res.status(401).json({ error: 'Sin sesión' });
    const u = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { Authorization: auth, apikey: SUPABASE_ANON_KEY }
    });
    if (!u.ok) return res.status(401).json({ error: 'Sesión no válida' });

    const key = process.env.GEMINI_API_KEY;
    if (!key) return res.status(500).json({ error: 'Falta configurar GEMINI_API_KEY en Vercel' });

    const body = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {});
    const { data, mimeType } = body;
    if (!data || !mimeType) return res.status(400).json({ error: 'Falta el archivo' });

    const prompt = `Eres un asistente contable chileno. Lee esta factura electrónica chilena (SII) y extrae los datos.
Reglas:
- "proveedor": razón social del EMISOR (quien vende), no del receptor.
- "rut_proveedor": RUT del emisor con guion (ej 76.123.456-7).
- "folio": número de folio de la factura.
- "fecha": fecha de emisión en formato AAAA-MM-DD.
- "tipo": "exenta" si es Factura No Afecta o Exenta Electrónica (tipo 34) o no tiene IVA; si no, "afecta".
- "monto_neto", "iva", "monto_exento", "monto_total": números enteros en pesos, sin puntos ni signos.
- "detalle": lista de los ítems con descripcion, cantidad y total de la línea.
Si un dato no aparece, usa "" o 0.`;

    const schema = {
      type: 'OBJECT',
      properties: {
        proveedor: { type: 'STRING' },
        rut_proveedor: { type: 'STRING' },
        folio: { type: 'STRING' },
        fecha: { type: 'STRING' },
        tipo: { type: 'STRING', enum: ['afecta', 'exenta'] },
        monto_neto: { type: 'NUMBER' },
        iva: { type: 'NUMBER' },
        monto_exento: { type: 'NUMBER' },
        monto_total: { type: 'NUMBER' },
        detalle: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              descripcion: { type: 'STRING' },
              cantidad: { type: 'NUMBER' },
              total: { type: 'NUMBER' }
            }
          }
        }
      },
      required: ['proveedor', 'folio', 'fecha', 'tipo', 'monto_neto', 'iva', 'monto_total']
    };

    const reqBody = JSON.stringify({
      contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mimeType, data } }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0 }
    });
    let j = null, lastErr = 'Error de la IA', saturado = false;
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    outer:
    for (const model of MODELS) {
      for (let intento = 0; intento < 2; intento++) {
        const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: reqBody
        });
        const jj = await r.json().catch(() => ({}));
        if (r.ok) { j = jj; break outer; }
        lastErr = jj?.error?.message || `Error de la IA (${r.status})`;
        const ocupado = r.status === 503 || r.status === 429 || r.status >= 500 || /high demand|overloaded|unavailable|try again/i.test(lastErr);
        const noExiste = r.status === 404 || /not (found|available|supported)|no longer available/i.test(lastErr);
        if (ocupado) { saturado = true; if (intento === 0) { await sleep(1200); continue; } break; }
        if (noExiste) break;
        break outer; // otro error (clave, imagen, etc.): informar
      }
    }
    if (!j && saturado) lastErr = 'La IA de Google está saturada en este momento. Prueba de nuevo en un minuto';
    if (!j) return res.status(502).json({ error: lastErr });
    const text = j?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '{}';
    return res.status(200).json(JSON.parse(text));
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Error inesperado' });
  }
};
