/* Preloaded into the local server by qa/local-server-stale-write.test.cjs.
   The site lookup asks NASA POWER for a month of sunshine; here that answer is
   canned and takes SLOW_LOOKUP_MS to arrive, as a real one does on a network.
   Every other request goes out untouched. */
'use strict';
const send = globalThis.fetch;
const delay = Number(process.env.SLOW_LOOKUP_MS || 1200);
globalThis.fetch = async function (url, init) {
  if (!/power\.larc\.nasa\.gov/.test(String(url))) return send(url, init);
  await new Promise((resolve) => setTimeout(resolve, delay));
  const days = {}, wind = {};
  for (let d = 1; d <= 28; d++) { const key = '202611' + String(d).padStart(2, '0'); days[key] = 5.1; wind[key] = 3.2; }
  return new Response(JSON.stringify({
    geometry: { coordinates: [73.786, 18.559, 560] },
    properties: { parameter: { ALLSKY_SFC_SW_DWN: days, WS10M: wind } }
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });
};
