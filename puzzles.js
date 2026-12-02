import { Chess as LichessChess } from './vendor/chess.js';
// Mat Bulmacaları: 17 mat çeşidinden 5’er adet, toplam 85 hazır bulmaca. Lichess taktikleri ayrıca internetten alınır.
const CH=(()=>{
// Minimal chess core (no castling / en passant needed for puzzle positions)
const FILES = 'abcdefgh';
const sqName = s => FILES[s & 7] + ((s >> 3) + 1);
const sqIdx = n => (n.charCodeAt(0) - 97) + 8 * (n.charCodeAt(1) - 49);
const isW = p => p && p === p.toUpperCase();
const colorOf = p => (p ? (isW(p) ? 'w' : 'b') : null);
const KN = [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]];
const KG = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const DG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const OR = [[1, 0], [-1, 0], [0, 1], [0, -1]];

function parseFen(fen) {
  const [pl, side] = fen.trim().split(/\s+/);
  const b = new Array(64).fill('');
  const rows = pl.split('/');
  for (let r = 0; r < 8; r++) {
    let f = 0;
    for (const ch of rows[r]) {
      if (/\d/.test(ch)) f += +ch; else { b[(7 - r) * 8 + f] = ch; f++; }
    }
  }
  return { b, side: side || 'w' };
}
const clone = pos => ({ b: pos.b.slice(), side: pos.side });
const opp = c => (c === 'w' ? 'b' : 'w');

function attacked(b, sq, by) { // is sq attacked by color `by`
  const f = sq & 7, r = sq >> 3;
  // pawns
  const pr = by === 'w' ? r - 1 : r + 1;
  if (pr >= 0 && pr < 8) for (const df of [-1, 1]) {
    const pf = f + df; if (pf < 0 || pf > 7) continue;
    if (b[pr * 8 + pf] === (by === 'w' ? 'P' : 'p')) return true;
  }
  const N = by === 'w' ? 'N' : 'n', K = by === 'w' ? 'K' : 'k';
  for (const [df, dr] of KN) { const nf = f + df, nr = r + dr; if (nf >= 0 && nf < 8 && nr >= 0 && nr < 8 && b[nr * 8 + nf] === N) return true; }
  for (const [df, dr] of KG) { const nf = f + df, nr = r + dr; if (nf >= 0 && nf < 8 && nr >= 0 && nr < 8 && b[nr * 8 + nf] === K) return true; }
  const R = by === 'w' ? 'R' : 'r', Bp = by === 'w' ? 'B' : 'b', Q = by === 'w' ? 'Q' : 'q';
  for (const [df, dr] of OR) { let nf = f + df, nr = r + dr; while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) { const p = b[nr * 8 + nf]; if (p) { if (p === R || p === Q) return true; break; } nf += df; nr += dr; } }
  for (const [df, dr] of DG) { let nf = f + df, nr = r + dr; while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) { const p = b[nr * 8 + nf]; if (p) { if (p === Bp || p === Q) return true; break; } nf += df; nr += dr; } }
  return false;
}
function kingSq(b, c) { const k = c === 'w' ? 'K' : 'k'; return b.indexOf(k); }
function inCheck(pos, c = pos.side) { const k = kingSq(pos.b, c); return k >= 0 && attacked(pos.b, k, opp(c)); }
function pieceAttacks(b, s) { // squares attacked by piece at s
  const p = b[s], t = p.toUpperCase(), f = s & 7, r = s >> 3, out = [];
  if (t === 'P') { const dr = isW(p) ? 1 : -1; for (const df of [-1, 1]) { const nf = f + df, nr = r + dr; if (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) out.push(nr * 8 + nf); } return out; }
  if (t === 'N' || t === 'K') { for (const [df, dr] of (t === 'N' ? KN : KG)) { const nf = f + df, nr = r + dr; if (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) out.push(nr * 8 + nf); } return out; }
  const dirs = t === 'R' ? OR : t === 'B' ? DG : OR.concat(DG);
  for (const [df, dr] of dirs) { let nf = f + df, nr = r + dr; while (nf >= 0 && nf < 8 && nr >= 0 && nr < 8) { out.push(nr * 8 + nf); if (b[nr * 8 + nf]) break; nf += df; nr += dr; } }
  return out;
}
function pseudo(pos) {
  const { b, side } = pos, mv = [];
  for (let s = 0; s < 64; s++) {
    const p = b[s]; if (!p || colorOf(p) !== side) continue;
    const t = p.toUpperCase(), f = s & 7, r = s >> 3;
    if (t === 'P') {
      const dr = side === 'w' ? 1 : -1, sr = side === 'w' ? 1 : 6, pr = side === 'w' ? 7 : 0;
      const nr = r + dr;
      if (nr >= 0 && nr < 8) {
        if (!b[nr * 8 + f]) {
          if (nr === pr) for (const pc of 'qrbn') mv.push({ from: s, to: nr * 8 + f, promo: pc });
          else { mv.push({ from: s, to: nr * 8 + f }); if (r === sr && !b[(r + 2 * dr) * 8 + f]) mv.push({ from: s, to: (r + 2 * dr) * 8 + f }); }
        }
        for (const df of [-1, 1]) {
          const nf = f + df; if (nf < 0 || nf > 7) continue;
          const tp = b[nr * 8 + nf];
          if (tp && colorOf(tp) !== side) {
            if (nr === pr) for (const pc of 'qrbn') mv.push({ from: s, to: nr * 8 + nf, promo: pc });
            else mv.push({ from: s, to: nr * 8 + nf });
          }
        }
      }
    } else {
      for (const to of pieceAttacks(b, s)) { const tp = b[to]; if (!tp || colorOf(tp) !== side) mv.push({ from: s, to }); }
    }
  }
  return mv;
}
function applyMove(pos, m) {
  const n = clone(pos); const p = n.b[m.from];
  n.b[m.to] = m.promo ? (isW(p) ? m.promo.toUpperCase() : m.promo) : p;
  n.b[m.from] = ''; n.side = opp(pos.side); return n;
}
function legalMoves(pos) {
  const res = [];
  for (const m of pseudo(pos)) {
    const n = applyMove(pos, m);
    const k = kingSq(n.b, pos.side);
    if (k >= 0 && !attacked(n.b, k, n.side)) res.push(m);
  }
  return res;
}
const isMate = pos => inCheck(pos) && legalMoves(pos).length === 0;
const uci = m => sqName(m.from) + sqName(m.to) + (m.promo || '');
function san(pos, m) {
  const p = pos.b[m.from], t = p.toUpperCase(), cap = !!pos.b[m.to];
  let s;
  if (t === 'P') {
    s = cap ? FILES[m.from & 7] + 'x' + sqName(m.to) : sqName(m.to);
    if (m.promo) s += '=' + m.promo.toUpperCase();
  } else {
    const others = legalMoves(pos).filter(o => o.to === m.to && o.from !== m.from && pos.b[o.from] === p);
    let dis = '';
    if (others.length) {
      if (!others.some(o => (o.from & 7) === (m.from & 7))) dis = FILES[m.from & 7];
      else if (!others.some(o => (o.from >> 3) === (m.from >> 3))) dis = '' + ((m.from >> 3) + 1);
      else dis = sqName(m.from);
    }
    s = t + dis + (cap ? 'x' : '') + sqName(m.to);
  }
  const n = applyMove(pos, m);
  if (isMate(n)) s += '#'; else if (inCheck(n)) s += '+';
  return s;
}

function orderMoves(pos,moves){const res=[];for(const m of moves){const n=applyMove(pos,m);let k;if(inCheck(n))k=legalMoves(n).length===0?0:1;else k=pos.b[m.to]?2:3;res.push({m,n,k})}return res.sort((a,b)=>a.k-b.k)}
function mateIn(pos,n){if(n<1)return false;for(const{m,n:p2,k}of orderMoves(pos,legalMoves(pos))){if(k===0)return true;if(n===1)continue;const rep=legalMoves(p2);if(!rep.length)continue;let all=true;for(const r of rep){if(!mateIn(applyMove(p2,r),n-1)){all=false;break}}if(all)return true}return false}
return{parseFen,legalMoves,applyMove,isMate,inCheck,mateIn,uci,colorOf,sqName,sqIdx};
})();
const ALL_DATA=[["Merdiven Matı","İki kale sırayla inerek şahı kenara iter.",[["1k6/6R1/8/8/8/8/8/1K5R w - - 0 1","h1h8",1],["8/4p1k1/p4pp1/Pp1PPppP/5rp1/K5PP/8/b3r3 b - - 0 1","e1e3 a3a2 f4f2 a2a1 e3e1",3],["1k3r2/pppp4/pp6/1p2r3/3p2P1/K4RPP/n7/n7 b - - 0 1","f8f3 a3a2 e5e2 a2a1 f3f1",3],["1r6/5k1p/4p1p1/PQ2p1Pp/p2PPPp1/1r6/2r5/1R4K1 b - - 0 1","b3b1 b5f1 b1f1 g1f1 b8b1",3],["8/8/2p1p3/1pPPPppk/r2PPP2/2Pr2P1/1R2r3/B1K5 b - - 0 1","a4a1 b2b1 a1b1 c1b1 d3d1",3],["8/pppp1p2/2r1r3/1P3k2/1P1P4/PPQ4K/P6b/7n b - - 0 1","c6c3 h3h2 c3c2 h2h1 e6e1",3],["8/1pp4k/3p4/pp2NrP1/p4QP1/rN3q2/P2K3P/8 b - - 0 1","a3a2 d2c1 f3f1 f4f1 f5f1",3],["R5R1/b6k/1Rrp4/pp6/p1pp3K/PP2P3/4PP2/8 w - - 0 1","a8a7 c6c7 a7c7 h7g8 b6b8",3],["N7/k2p4/2R4R/6p1/P2P1pp1/P1Pn1P1r/6P1/1K5R w - - 0 1","c6c7 a7a8 h6h8 h3h8 h1h8",3],["7r/6p1/pkp2p2/1N1p4/prP3P1/3PP3/r6N/1Q4K1 b - - 0 1","b4b1 h2f1 b1f1 g1f1 h8h1",3]]],["Arka Sıra Matı","Şah kendi piyonlarının arkasında; kale son sıraya gelir.",[["1k6/ppp5/8/8/8/8/8/1K2R3 w - - 0 1","e1e8",1],["1r6/3ppp2/6pk/2p2pp1/P1P1p2r/2P1N3/4PPP1/6K1 b - - 0 1","b8b1 e3f1 b1f1 g1f1 h4h1",3],["5kr1/p4p1p/p1np4/2pp2rP/3P1p2/N4P2/PPP5/K7 b - - 0 1","g5g1 a3b1 g1b1 a1b1 g8g1",3],["6rk/1pb5/5p1p/1P2PP2/1p1pN1P1/7P/1PPP2N1/K1Q1q3 b - - 0 1","g8a8 a1b1 e1c1 b1c1 a8a1",3],["1r4n1/p4p2/3p2k1/4P3/p3P1pr/5P2/1NPPPP2/2K5 b - - 0 1","h4h1 b2d1 h1d1 c1d1 b8b1",3],["8/1p1p2pp/4k3/3rp1p1/4pp2/1P6/3rNPPP/N6K b - - 0 1","d2d1 e2g1 d1g1 h1g1 d5d1",3],["8/1p4p1/p3p3/1p1rPpkP/1P3p2/1r5P/2P1NPPP/1R5K b - - 0 1","b3b1 e2g1 b1g1 h1g1 d5d1",3],["2k5/1nppp3/8/P1p1P1p1/pR1p2p1/PP1PP2R/6P1/K3B3 w - - 0 1","h3h8 b7d8 h8d8 c8d8 b4b8",3],["k7/ppp3p1/n2R3p/p3pPB1/4P2P/2PRP3/1PP5/1K3B2 w - - 0 1","d6d8 a6b8 d8b8 a8b8 d3d8",3],["b2q3k/4nppp/8/2P2p2/1Rp2P2/2P3PN/P3PPP1/2KR4 w - - 0 1","d1d8 e7g8 d8g8 h8g8 b4b8",3]]],["Kucak Matı","Şah kendi taşlarıyla boğulmuş; at şah çeker.",[["kr6/pp6/8/1N6/8/8/8/1K6 w - - 0 1","b5c7",1],["8/3kpp2/8/pPPp2PP/1ppq1pP1/1P6/4NnPP/6K1 b - - 0 1","f2h3 g1h1 d4g1 e2g1 h3f2",3],["8/p2p3R/2k2p1q/b1p3p1/NpP3P1/4n1P1/PP1N4/nK6 b - - 0 1","h6h7 b1a1 h7h1 d2b1 e3c2",3],["Bk5n/pp1n4/1p1N4/P6p/1P1pP3/3N1PQ1/P4PK1/8 w - - 0 1","d6b5 b8a8 g3g8 d7b8 b5c7",3],["3N2kN/Q5pp/2p2n2/2P2P2/P1p1p2p/2K2PP1/1B4P1/8 w - - 0 1","a7f7 g8h8 f7f8 f6g8 d8f7",3],["Nk6/pp1n2p1/4Np2/pP3R2/1PbPK3/2P2P2/Q7/3B4 w - - 0 1","a2h2 b8a8 h2h8 d7b8 e6c7",3],["6kB/6pp/2pN1n2/p1P1p1P1/P3p3/2PP1P2/4K1P1/3Q2B1 w - - 0 1","d1b3 g8h8 b3b8 f6g8 d6f7",3],["6k1/3pnNpp/8/p1pQ2P1/1bp1p2p/6P1/1PP2P2/6K1 w - - 0 1","f7h6 g8h8 d5g8 e7g8 h6f7",3],["1k3r2/pbN1p3/p7/PP6/P2p1Q1p/1BP2P2/1P1NP2K/8 w - - 0 1","c7a6 b8a8 f4b8 f8b8 a6c7",3],["3r2k1/p3pNpp/1n3n2/3Qbp1p/2r1P1pp/1P5P/6P1/7K w - - 0 1","f7h6 g8h8 d5g8 f6g8 h6f7",3]]],["Öpücük Matı","Vezir şahın yanına gider, onu kendi şahınız korur.",[["7k/5Q2/6K1/8/8/8/8/8 w - - 0 1","f7f8",1],["2Q2N1k/npp3b1/pp2KP2/pp1Pp3/P2p4/4P3/1P2PB2/8 w - - 0 1","e6f7 g7f8 c8f8 h8h7 f8g7",3],["8/p7/2p3p1/p3PP2/1pP1PPPp/4PkP1/q4N2/3K2B1 b - - 0 1","b4b3 e5e6 a2c2 d1e1 c2e2",3],["6Q1/5q2/p2ppp2/pp2Pp1P/1Pn1Pp2/P1P2k2/P7/4n1K1 b - - 0 1","f7g8 g1f1 g8g2 f1e1 g2e2",3],["3Bk3/1p6/bp2K3/1qPQ2Pn/Q2b3p/8/1PN1PP1P/8 w - - 0 1","d5d7 b5d7 a4d7 e8f8 d7f7",3],["3b4/p6n/p2pr3/p2p1Pp1/ppP1P2q/2k2P2/6P1/Kn5Q b - - 0 1","h4h1 a1a2 h1g2 a2b1 g2b2",3],["1N6/2k3p1/K5p1/3r3P/p3pPpP/P4R1P/3QP2n/8 w - - 0 1","d2d5 c7c8 d5d7 c8b8 d7b7",3],["3n1b2/pp2p3/1pp1p3/1p1Pp3/P3P3/k5Pq/7Q/1K6 b - - 0 1","h3h2 b1c1 f8h6 c1b1 h2b2",3],["1n6/2p4p/2p1Bp2/pP1PP1P1/1pq2P2/2PP1k1K/B2P4/8 b - - 0 1","c4f4 e6g4 f4g4 h3h2 g4g2",3],["n3n3/2ppp3/2pp1bq1/2P3P1/p2p2PP/1P2kBp1/8/b4K2 b - - 0 1","e3f3 f1e1 g6c2 e1f1 c2f2",3]]],["Ara Sıra Matı","Öndeki taşı çek, arkadaki taş mat etsin.",[["2rkr3/2p1p3/8/3N4/8/8/8/3R3K w - - 0 1","d5b6",1],["8/8/5k1p/4p1p1/pP1P4/4P2r/PP1NPPP1/rn2K3 b - - 0 1","h3h1 d2f1 h1f1 e1f1 b1a3",3],["6k1/1B6/2p1p3/1p1r4/p1P3P1/N1P5/PPP4P/K2N1nr1 b - - 0 1","d5d1 a3b1 d1b1 a1b1 f1e3",3],["7n/pkNp4/p7/p6p/P3rP1p/N2P4/PPP5/K3Rn1r b - - 0 1","e4e1 a3b1 e1b1 a1b1 f1e3",3],["8/8/2kp4/5PPp/2N4P/2P5/1P2PPPN/rn2K1Rr b - - 0 1","h1g1 h2f1 g1f1 e1f1 b1c3",3],["7k/4p3/p1p5/3P1pP1/1P1P1p2/N1n5/PPP3P1/KQrn1r2 b - - 0 1","c3b1 a3b1 c1b1 a1b1 d1f2",3],["R1N1b2k/1p1p1ppp/3p3n/8/P4PP1/5P1K/PP1P4/4Q3 w - - 0 1","e1e8 h6g8 e8g8 h8g8 c8b6",3],["RNQ2n1k/5ppp/p4n2/3p2p1/2p3P1/3PPP2/3PP3/3K4 w - - 0 1","c8f8 f6g8 f8g8 h8g8 b8a6",3],["RN3q1k/5ppp/b4np1/4Pp2/1QPp4/P1P5/3P1K2/B7 w - - 0 1","b4f8 f6g8 f8g8 h8g8 b8a6",3],["RN1Q1n1k/2p2ppp/5n2/Pp3Pp1/3pp3/1P2P1K1/P7/b7 w - - 0 1","d8f8 f6g8 f8g8 h8g8 b8a6",3]]],["Çifte Şah Matı","Tek hamlede iki taş birden şah çeker.",[["2bkq3/2p1p3/3N4/8/8/8/8/3R3K w - - 0 1","d6b7",1],["4k3/1p4p1/p5pr/2pp1P2/8/2P1N3/1P2PPP1/rn2K3 b - - 0 1","h6h1 e3f1 h1f1 e1f1 b1d2",3],["8/1p6/6pk/3pP3/2pP2p1/N3P2P/PPPr4/K2Q1n1r b - - 0 1","d2d1 a3b1 d1b1 a1b1 f1d2",3],["8/7k/p1p2p1p/r1P5/1pP1N3/1P1N2PP/1PPP4/B2K2nr b - - 0 1","a5a1 d3c1 a1c1 d1c1 g1e2",3],["8/k2rB3/p7/1p2N3/pP3bP1/N5B1/PPP1PP2/K2R1n1r b - - 0 1","d7d1 a3b1 d1b1 a1b1 f1d2",3],["1RNR1n1k/5ppp/1p5n/P7/2P2bp1/2KP4/P3P2P/8 w - - 0 1","d8f8 h6g8 f8g8 h8g8 c8e7",3],["R1NRr2k/5ppp/1p5n/1p5n/Ppp3p1/1P6/PN6/1K6 w - - 0 1","d8e8 h6g8 e8g8 h8g8 c8e7",3],["3k2NR/Rpppn1p1/6p1/P7/PPp1p2p/P1K1P3/1nP5/8 w - - 0 1","a7a8 e7c8 a8c8 d8c8 g8e7",3],["8/8/1k4p1/4P1Pp/1Pp5/3P4/1b1qNPPP/r1n1R2K b - - 0 1","d2e1 e2g1 e1g1 h1g1 c1e2",3],["k3bN1R/ppp5/1pnp2Q1/1p4p1/3P1B2/BK6/P2P4/8 w - - 0 1","g6e8 c6b8 e8b8 a8b8 f8d7",3]]],["Boden Matı","İki fil çaprazdan kesişerek şahı mat eder.",[["4rk2/4p3/8/8/2B5/8/3B4/1K6 w - - 0 1","d2h6",1],["3b4/3k2pb/bp4b1/P7/rP5b/7P/1NP4P/1NKN4 b - - 0 1","d8g5 d1e3 g5e3 c1d1 g6h5",3],["6N1/3p3b/3k4/2pPbpP1/2p3r1/3q2P1/2PP1bb1/1BKN4 b - - 0 1","d3a3 d1b2 e5b2 c1d1 g2f3",3],["8/p5qn/p3bp2/2PPbr1p/kP2p2p/8/4BP2/4RKB1 b - - 0 1","f5f2 f1f2 e5d4 f2f1 e6h3",3],["4n1r1/2kpp3/r2b1pbp/1Pq3Pp/1pp5/1p6/2P1P3/5KB1 b - - 0 1","a6a1 f1g2 c5g5 g2h1 g6e4",3],["1k6/4n2p/rp1pbpp1/3P4/1pNb4/1b3P2/2P3N1/4QK1n b - - 0 1","b3c4 e1e2 a6a1 g2e1 e6h3",3],["1rkr2B1/2p2Q1N/8/P3PPpK/3B3p/1N6/2P1P2P/7B w - - 0 1","f7e6 d8d7 e6e8 d7d8 g8e6",3],["1nk5/1bpb1R2/3p4/3B1PKP/1pn2P2/P2P4/1B6/N7 w - - 0 1","f7f8 d7e8 d5e6 c8d8 b2f6",3],["b7/2b2p2/p7/5P1P/B4P1p/NPb2P1P/1PP2k2/1RKQ2b1 b - - 0 1","c7f4 d1d2 c3d2 c1d1 a8f3",3],["rk6/ppb4p/6p1/1K6/PB1BP1p1/2B2RP1/1P3R2/3B4 w - - 0 1","f3f8 c7d8 d4e5 b8c8 d1g4",3]]],["Legal Matı","Vezir fedasından sonra küçük taşlarla mat.",[["rnb1q1nr/p1Bk1ppp/1p2p3/3N4/3P4/5N2/PPP1PPPP/R2KbB1R w - - 0 1","f3e5",1],["2k5/3pp2b/p4nb1/2P3p1/P2n4/2r1P3/R2n2P1/2BKQ3 b - - 0 1","g6c2 a2c2 h7c2 d1d2 f6e4",3],["b5R1/8/3p1p2/1Pp1Pp1k/p1p1bn2/2n1P3/5n2/4QKB1 b - - 0 1","e4g2 g8g2 a8g2 f1f2 c3e4",3],["8/7p/p1bp3p/2k2pn1/2p2n1N/2P1Pb2/5n2/B3QKB1 b - - 0 1","f3g2 h4g2 c6g2 f1f2 g5e4",3],["8/1p6/1k4n1/ppp3r1/p3nPPP/2q2P2/2BbnP2/3K1Q2 b - - 0 1","c3a1 c2b1 a1b1 d1e2 g6f4",3],["8/5pp1/1k1p3b/1P3P1p/4n3/PP2bP1n/PPQ1n3/3BKQ2 b - - 0 1","e3d2 c2d2 h6d2 e1e2 h3f4",3],["1q6/8/2knb3/3p3p/N4nPp/P3P3/3Q1nbP/4K1B1 b - - 0 1","b8b1 d2d1 b1d1 e1f2 d6e4",3],["2qkb3/3Bb1p1/2p2q2/2BN2P1/1BppNpp1/8/4P1P1/2K5 w - - 0 1","c5e7 f6e7 b4e7 d8d7 e4c5",3],["3bk1q1/3rP3/p1B2p1Q/Pp2N3/2P2p1P/3P2N1/1PB5/6K1 w - - 0 1","h6f8 g8f8 c6d7 e8e7 g3f5",3],["3bkq2/1p2B3/1ppr1p1p/1ppPNBP1/3N2Bp/2K5/6b1/8 w - - 0 1","f5d7 d6d7 g4d7 e8e7 d4f5",3]]],["Anastasia Matı","At kaçış karelerini tutar, kale kenardan mat eder.",[["8/kp1N4/8/8/8/8/7K/6R1 w - - 0 1","g1a1",1],["6k1/1pB2p1b/p5r1/pP1P1P2/P7/N2PP2K/B1P1n1P1/6r1 b - - 0 1","g1h1 c7h2 h1h2 h3h2 g6h6",3],["8/2p2k2/1p4pp/1Pp3pp/P1r1r1Pp/7P/1P1n2PP/KQ6 b - - 0 1","c4a4 b1a2 a4a2 a1a2 e4a4",3],["5R2/1p1Nbr2/k1n5/2R3nP/6P1/1P5P/1P2PPP1/4K3 w - - 0 1","f8a8 c6a7 a8a7 a6a7 c5a5",3],["6r1/1pnq3N/pp2k3/2p1B1P1/1pPp4/1PP5/4n1P1/7K b - - 0 1","d7h7 e5h2 h7h2 h1h2 g8h8",3],["8/1p6/1r2p1k1/PrpB4/3pPp1b/5PP1/1P1n1P1N/K7 b - - 0 1","b5a5 d5a2 a5a2 a1a2 b6a6",3],["8/p1pp4/1kp3r1/1p2P3/1pPPPQ2/1P5K/N3n1P1/r6Q b - - 0 1","a1h1 f4h2 h1h2 h3h2 g6h6",3],["2R4b/3pNpp1/1n3n1k/2p1p3/1p6/2BPPKR1/N5P1/8 w - - 0 1","c8h8 f6h7 h8h7 h6h7 g3h3",3],["4R3/1p1N4/k6p/3P1p1p/3b2P1/1RPP3K/2PPPP2/6B1 w - - 0 1","e8a8 d4a7 a8a7 a6a7 b3a3",3],["2R5/1p1Npp2/k1nppN2/2R1P2P/8/6PP/P1P1P2P/4K3 w - - 0 1","c8a8 c6a7 a8a7 a6a7 c5a5",3]]],["Damiano Matı","Piyonun koruduğu vezir şahı köşede mat eder.",[["1kr5/2p5/1P6/Q7/8/8/8/1K6 w - - 0 1","a5a7",1],["2q3k1/4R3/2p1p2p/b1pPP2p/3PP3/2p1P3/3P4/1KnR4 b - - 0 1","c8b8 e7b7 b8b7 b1c1 b7b2",3],["2n5/5q2/2p5/4pkPP/1RPppB2/1p1P1P2/2PP1P2/KnR5 b - - 0 1","f7a7 b4a4 a7a4 a1b1 a4a2",3],["7N/3k4/8/PpP1qp2/b3P1p1/2P1P1p1/4PPB1/5RbK b - - 0 1","e5h8 g2h3 h8h3 h1g1 h3h2",3],["1k1Nr3/4pp2/3P3p/P3p1p1/P4Qp1/K1P5/1P1PP1P1/8 w - - 0 1","f4b4 b8c8 b4b7 c8d8 b7c7",3],["1kBr2b1/3p4/2P1n2p/1pp3P1/Q2p1Prp/1K6/3P3P/4Q3 w - - 0 1","a4b5 b8c7 e1e5 c7c8 b5b7",3],["3b1rNk/1p3p2/6P1/2pPp3/pP3p2/2PQ3b/P3PP1P/7K w - - 0 1","d3h3 d8h4 h3h4 h8g8 h4h7",3],["5rNk/p1p2p2/p1pb2P1/1p1Pp3/2Pp2n1/PP1Q3b/4K3/8 w - - 0 1","d3h3 g4h6 h3h6 h8g8 h6h7",3],["1rNr4/1pk5/2P1p1p1/1Pp3Bp/pP1PQ2P/4K3/P3N1P1/8 w - - 0 1","b5b6 c7c8 e4e6 d8d7 e6d7",3],["1k1Nr3/4pp1p/2pPp3/3P1P2/1pp4N/Q1B5/1n5K/8 w - - 0 1","a3b4 b8c8 b4b7 c8d8 b7c7",3]]],["Lolli Matı","Piyonun koruduğu vezir g7’de mat eder.",[["1kr5/pp6/Q1P5/8/8/5B2/8/1K6 w - - 0 1","a6b7",1],["8/1p1q4/p1pp4/2PP1k2/PPp1p3/N2P2pK/1P2PP2/5nR1 b - - 0 1","d7h7 h3g2 h7h2 g2f1 h2f2",3],["4q3/1ppp3p/p5p1/1PP2k1P/PPBP4/5p2/2q2RPP/6K1 b - - 0 1","e8e1 c4f1 e1f1 f2f1 c2g2",3],["8/k7/p5p1/1QrpN1q1/PB1ppP2/3P1p2/5RPP/6K1 b - - 0 1","c5c1 b4e1 c1e1 f2f1 g5g2",3],["8/1b1p4/2pp3k/1pP4q/2q5/3p4/1PPRPP2/1KN4r b - - 0 1","h1c1 b1c1 h5h1 d2d1 c4c2",3],["5Nrk/1p2pp2/2p1p1P1/P7/3P1KP1/B1PQ4/P3P2P/8 w - - 0 1","d3h3 h8g7 h3h7 g7f8 h7f7",3],["2k5/1ppr3p/3P1q2/4pp2/2QpPP1p/P1PK1P2/1P6/6R1 w - - 0 1","g1g8 f6d8 g8d8 d7d8 c4c7",3],["1k4nR/ppr2Q2/2P1q2p/2p2p2/p2pPp1P/3P1KP1/8/8 w - - 0 1","h8g8 e6c8 g8c8 c7c8 f7b7",3],["2k5/1ppr2Q1/1nnP1Rp1/ppP1pp2/1P6/1KP2N2/3P1P2/8 w - - 0 1","f6f8 c6d8 f8d8 d7d8 g7c7",3],["2kN4/2rpp3/q1PQ2p1/2pp3P/3p1p2/Q7/Kn5P/8 w - - 0 1","a3a6 c8d8 a6a8 c7c8 d6d7",3]]],["Opera Matı","Fil kaçışı keser, kale son sıradan mat eder.",[["3k2n1/2p5/8/1B6/8/8/8/1K2R3 w - - 0 1","e1e8",1],["4n3/8/p5pq/1N2rkP1/P1Pp1Pp1/P5b1/3P1BP1/5bK1 b - - 0 1","h6h2 g1f1 h2h1 f2g1 e5e1",3],["8/p1pn2pp/2p2r1k/1b5P/6Bp/Pq6/1P1P1N1P/r2RK3 b - - 0 1","a1d1 g4d1 b3e6 f2e4 f6f1",3],["2kn1bR1/p2pB3/2pB4/3pP1p1/3p2p1/3K1P2/6RP/8 w - - 0 1","g2b2 d8b7 g8f8 b7d8 b2b8",3],["4k3/8/1rp2R2/p3PP1P/P3b1q1/6PP/P1BPR3/2nK4 b - - 0 1","g4e2 d1c1 e2f1 c2d1 b6b1",3],["8/pk6/pr3p1p/2p3Pn/P1p1b1B1/2PB4/3P1P2/2KBq3 b - - 0 1","e4d3 g4f3 b7b8 f3h5 b6b1",3],["1kN5/bpb5/1Q2p2p/B2R4/p2K1p2/P1P4P/6PP/8 w - - 0 1","b6a7 b8c8 a7a8 c7b8 d5d8",3],["3kN3/3pb1p1/8/4p3/1B1QP2p/P2PPR2/1P1P2P1/6K1 w - - 0 1","d4b6 d8e8 b6b8 e7d8 f3f8",3],["3Nb1q1/3kp3/p1R3p1/p3pp2/2Bp1pP1/5K2/B7/7r w - - 0 1","c4e6 g8e6 a2e6 d7d8 c6c8",3],["5k2/1N2p3/p2Qpn2/3B4/b1BK1pR1/PPP4P/1P1P4/r7 w - - 0 1","d6e6 a4e8 e6g8 f6g8 g4g8",3]]],["Anderssen Matı","Piyon ve fil kaleyi korur, kale h8’de mat eder.",[["1k6/1Pp5/8/8/8/5B2/8/RK6 w - - 0 1","a1a8",1],["8/2p1k3/5pp1/2pPp1P1/2P1r2P/1PP1pQb1/q5P1/5bK1 b - - 0 1","a2f2 f3f2 e3f2 g1f1 e4e1",3],["2k5/p7/N7/1p2p1p1/p1pb3B/P1rr4/1PP1PpK1/1B3n2 b - - 0 1","d3g3 h4g3 c3g3 g2f1 g3g1",3],["8/kpp2p2/4p2p/2b1Q1Pp/2p3P1/2r2r2/nP2PpK1/5n2 b - - 0 1","f3g3 e5g3 c3g3 g2f1 g3g1",3],["8/pkppp2b/7p/P1pPr3/1p1P1b2/3P1p2/1P3KP1/5nn1 b - - 0 1","f4g3 f2g1 f3f2 g1f1 e5e1",3],["8/2k1p1p1/1b1p4/1p1pN1PP/8/rq4RR/1P2PpK1/5n2 b - - 0 1","b3g3 h3g3 a3g3 g2f1 g3g1",3],["1k1B4/1ppR2pp/pBrP2p1/2p5/PrP3P1/2P5/7K/8 w - - 0 1","d8c7 c6c7 d6c7 b8c8 d7d8",3],["5N1k/2p1pPq1/1R4r1/1P5p/4p1p1/PB1P1P2/1Q1K4/8 w - - 0 1","b2g7 h8g7 b6g6 g7f8 g6g8",3],["1N6/1pk3p1/1pP3p1/6pp/1p2p1P1/1P5P/3R2P1/2NK2B1 w - - 0 1","g1h2 c7c8 c6c7 b6b5 d2d8",3],["7b/3r4/2p1bk1p/4pPpP/1p4p1/PPp4P/PPK4P/1n6 b - - 0 1","e6f5 c2c1 c3c2 h3g4 d7d1",3]]],["Epaulette Matı","Şahın iki yanında kendi taşlarının apolet gibi kaçış karelerini kapattığı mat motifi.",[["3rkr2/8/8/4Q3/8/8/8/4K3 w - - 0 1","e5e6",1],["2q5/6p1/1p5k/2Pp3p/2PP1b1p/2PP4/1P1P4/2RnRK2 b - - 0 1","c8h3 f1e2 h3g2 e2d1 g2d2",3],["8/8/k2qp3/3p1p2/b2pp2b/PP4n1/1P1P2nK/4NNR1 b - - 0 1","g3f1 h2g2 d6g3 g2f1 g3f2",3],["7r/1p4pQ/p4p2/kP1P1p2/2P1b1Pq/1P4N1/2q5/5NKQ b - - 0 1","h4h1 h7h1 h8h1 g3h1 c2g2",3],["3RqRnb/Q1q1k1np/p6p/pP3P1B/3p4/8/P3K3/8 w - - 0 1","a7c7 e7f8 d8e8 g7e8 c7f7",3],["4nk2/1pQ2qr1/ppp5/1P1B2P1/PK2p3/3PN3/1P3P1R/8 w - - 0 1","h2h8 f7g8 h8g8 g7g8 c7f7",3],["1rNr4/1k2p1p1/2r3p1/2Q1BpPP/1pP1p1PP/2PP4/7K/8 w - - 0 1","c5b5 c6b6 b5b6 b7c8 b6c7",3],["2r5/1Qnk1p2/p5pp/P3R1pN/p3KpP1/P2P3P/4P2b/8 w - - 0 1","h5f6 d7d8 e5e8 c7e8 b7d7",3],["rRr5/k6q/3pp3/3BP2P/4RpPb/PP3KP1/3PQ3/4N3 w - - 0 1","e2a6 a7b8 a6b6 h7b7 b6b7",3],["k7/pqpp3p/8/5p1b/P2p1pb1/1P3BP1/1P3r2/B2NKN2 b - - 0 1","b7f3 d1c3 f2g2 c3d1 f3e2",3]]],["Arabian Matı","Kale ve atın koordineli biçimde şahı kenarda mat ettiği klasik motif.",[["7k/6R1/5N2/8/8/8/8/6K1 w - - 0 1","g7g8",1],["8/p7/1p2pp2/p2Pp1kN/PRpn1R2/7P/r2n4/6Kn b - - 0 1","d2f3 f4f3 d4f3 g1h1 a2h2",3],["8/1p3p2/2p2p1p/3k1P1P/p3n3/1PQ3P1/N3nr2/bK3B2 b - - 0 1","e2c3 a2c3 e4c3 b1a1 f2a2",3],["6kN/pR5N/1p3qp1/2pp3P/2P1N2P/2b4P/2P3PK/8 w - - 0 1","h7f6 c3f6 e4f6 g8h8 b7h7",3],["4N1kN/1R1N4/1p3n2/1PPP4/Ppp1p1pp/8/Pb3K1P/8 w - - 0 1","d7f6 b2f6 e8f6 g8h8 b7h7",3],["Nk6/N2R2p1/2n2bpp/P2pnPp1/p2N3P/4P3/1P6/2K5 w - - 0 1","a7c6 e5c6 d4c6 b8a8 d7a7",3],["6kB/R2N4/3p2p1/p1p5/Pp3PNb/2PPP1P1/1K2P1bP/8 w - - 0 1","d7f6 h4f6 g4f6 g8h8 a7h7",3],["n5kN/3R3N/p1r5/3rpp2/1pp1N2P/4K3/PP2P3/8 w - - 0 1","h7f6 c6f6 e4f6 g8h8 d7h7",3],["6kN/3R3N/1p6/5rpN/1Kp1p3/PP2PP2/3P3P/2n5 w - - 0 1","h7f6 f5f6 h5f6 g8h8 d7h7",3],["Nk6/N1R1Nn2/1p3p2/1b3P1P/1pn1p2p/3P1P2/6K1/8 w - - 0 1","a7c6 b5c6 e7c6 b8a8 c7a7",3]]],["Swallow’s Tail Mate","Vezirin şah çevresindeki kaçış karelerini sınırlayarak oluşturduğu kuyruk biçimli mat ağı.",[["6k1/5ppp/5Q2/8/8/8/8/6K1 w - - 0 1","f6d8",1],["3b4/4p3/2kpr3/p4pbB/Pp1p4/4q2N/P1PnPnPK/8 b - - 0 1","d2f1 h2g1 f2h3 g1f1 e3f2",3],["4k3/2p2n2/1pq3n1/P3P3/1P1pbpPp/8/KPrP4/8 b - - 0 1","c6a4 a2b1 c2c1 b1c1 a4c2",3],["1B6/pkp3n1/5Q2/p1p3p1/PpB3Pp/1KP2PP1/6P1/8 w - - 0 1","c4a6 b7a8 f6c6 a8b8 c6b7",3],["8/kpNp1pp1/q2N4/3P4/1P1pP1KP/P3P3/2P1R1PQ/8 w - - 0 1","d6c8 a7b8 c7a6 b8c8 h2c7",3],["2r5/kpNpp3/r2N1pp1/3pQ3/2P1p1P1/2KP4/1P2P2P/8 w - - 0 1","d6c8 a7b8 c7a6 b8c8 e5c7",3],["3B2Nk/2nb1p1p/p3N3/1ppn4/pp1P3p/3P3P/5Q2/4K3 w - - 0 1","d8f6 d5f6 f2f6 h8g8 f6g7",3],["6Bk/3p1p1p/4p1pQ/pP5q/1P5P/3PP1B1/PK4PB/5N2 w - - 0 1","g3e5 h5e5 h2e5 h8g8 h6g7",3],["8/kp1p2pp/1N1bp1r1/4BP2/p1pQP1pK/7P/P3P3/4n3 w - - 0 1","b6c8 a7b8 d4d6 b8c8 d6c7",3],["kB6/p1pQ1Np1/4B2p/1pP1nP1p/P5PK/PP5P/1P6/8 w - - 0 1","e6d5 e5c6 d7c6 a8b8 c6b7",3]]],["Pawn Mate","Son mat hamlesinin piyon tarafından yapıldığı mat.",[["7k/5P2/6K1/8/8/8/8/8 w - - 0 1","f7f8q",1],["1r6/3qN2k/8/PpP1PN2/PP4b1/1p5P/P5P1/nK6 b - - 0 1","d7d1 b1b2 d1c2 b2a1 b3b2",3],["8/6p1/krp5/P3pp2/2P1pP2/1p5P/Pr4P1/n1K4b b - - 0 1","b2c2 c1d1 b3b2 a2a4 b2b1q",3],["8/4pp2/1b3prp/Pk1pPp2/2p4P/nq2P1p1/3P3P/5K2 b - - 0 1","g3g2 f1f2 b3d1 e5e6 g2g1q",3],["1r6/7b/p3kp1p/p5PP/p1P1Pp2/1p2n2P/P1R5/Kn6 b - - 0 1","b3c2 g5g6 b1c3 g6h7 c2c1q",3],["n4q2/6k1/2pp2N1/1r1P2P1/1ppPP1bP/1p2P3/P4P2/nK6 b - - 0 1","f8f2 e4e5 f2c2 b1a1 b3b2",3],["2Q5/6Np/2b2kP1/P2p3P/ppB2p2/1b3PR1/1K5P/8 w - - 0 1","c8e6 f6g7 e6f7 g7h8 g6g7",3],["2r5/ppp2p2/1p4r1/1kP1p2p/b2b3P/3n2p1/1N3R1P/7K b - - 0 1","g3f2 h2h3 g6g1 h1h2 f2f1n",3],["8/6r1/p3pp2/k1P5/Pp5P/1P1nb1p1/2P1PR1P/7K b - - 0 1","g3f2 h2h3 e3f4 c2c3 f2f1q",3],["6nk/1p4pp/1r3pb1/P3P1P1/P2n4/1p3P2/P1Q5/K7 b - - 0 1","b3c2 a2a3 b6b1 a1a2 c2c1n",3]]]];
// Fry Chess Akademisi için her mat türünden 5 bulmaca: 1 örnek + 4 üç hamlede mat.
export const DATA=ALL_DATA.map(([name,description,puzzles])=>[name,description,puzzles.slice(0,5)]);
const TOTAL=85;
const KEY='frychess_mat_puzzles_v1';
let solved;try{solved=new Set(JSON.parse(localStorage.getItem(KEY)||'[]'))}catch{solved=new Set()}
let t=0,n=0,M=3,pos=null,line=[],sel=null,done=false,busy=false,flip=false,played=0,hintSq=null,hintMove=null,hintStage=0,ctx=null,mixedMode=true;
let lichessMode=false, lichessGame=null, lichessSolution=[], lichessIndex=0, lichessMeta=null, lichessQueue=[];
let integratedMode=false, mixedQueue=[], mixedIndex=0, offlineBlocked=false;
const LICHESS_TARGET=135, LICHESS_SEEN_KEY='frychess_lichess_seen_v35', MIXED_SEEN_KEY='frychess_lichess_mixed_seen_v1';
let lichessSeen=(()=>{try{return new Set(JSON.parse(localStorage.getItem(LICHESS_SEEN_KEY)||'[]'))}catch{return new Set()}})();
let mixedLichessSeen=(()=>{try{return new Set(JSON.parse(localStorage.getItem(MIXED_SEEN_KEY)||'[]'))}catch{return new Set()}})();
function activeLichessSeen(){return integratedMode?mixedLichessSeen:lichessSeen}
function saveLichessSeen(){const set=activeLichessSeen(),key=integratedMode?MIXED_SEEN_KEY:LICHESS_SEEN_KEY;try{localStorage.setItem(key,JSON.stringify([...set]))}catch{}}
function lichessProgress(){return Math.min(activeLichessSeen().size,LICHESS_TARGET)}
function showLichessComplete(){done=true;busy=false;lichessGame=null;msg('135 farklı çevrimiçi taktik bulmacası gösterildi!','ok');q('pzi').textContent='Çevrimiçi taktik setini tamamladın.';}
function shuffle(a){for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]]}return a}
function beginMixed(){
  integratedMode=true;mixedMode=true;lichessMode=false;mixedIndex=0;offlineBlocked=false;
  mixedLichessSeen.clear();try{localStorage.setItem(MIXED_SEEN_KEY,'[]')}catch{}
  const items=[];for(let ti=0;ti<DATA.length;ti++)for(let ni=0;ni<DATA[ti][2].length;ni++)items.push({type:'mate',t:ti,n:ni});
  for(let i=0;i<LICHESS_TARGET;i++)items.push({type:'lichess'});
  mixedQueue=shuffle(items);startMixedCurrent();
}
function startMixedCurrent(){
  if(mixedIndex>=mixedQueue.length){done=true;busy=false;lichessMode=false;lichessGame=null;q('pzb').innerHTML='';q('pznums').innerHTML='';msg('220 bulmacalık karışık set tamamlandı!','ok');q('pzi').textContent='85 mat + 135 farklı çevrimiçi taktik tamamlandı.';q('pzsel').value='mix';return;}
  const item=mixedQueue[mixedIndex];
  if(item.type==='mate'){lichessMode=false;lichessMeta=null;load(item.t,item.n);q('pzsel').value='mix';q('pzi').textContent=`Karışık set ${mixedIndex+1}/220 · Mat ${mixedQueue.slice(0,mixedIndex+1).filter(x=>x.type==='mate').length}/85 · Çevrimiçi taktikler aralara karıştırıldı.`;}
  else loadLichess(true);
}
function nextMixed(){if(!navigator.onLine){showOffline();return}if(offlineBlocked){offlineBlocked=false;startMixedCurrent();return;}const current=mixedQueue[mixedIndex];if(current?.type==='lichess'&&!lichessMeta){startMixedCurrent();return;}mixedIndex++;startMixedCurrent();}
const q=id=>document.getElementById(id);
const css=`
#pz{--pzl:#ebecd0;--pzd:#739552}
#pz select{width:100%;padding:12px;font-size:16px;border-radius:10px;border:0;background:var(--card);color:var(--fg);margin-bottom:8px}
#pznums{display:grid;grid-template-columns:repeat(10,1fr);gap:4px;margin-bottom:10px}
#pznums button{padding:9px 0;font-size:13px;border-radius:8px}
#pznums button.on{background:var(--g);color:#fff}
#pznums button.ok{box-shadow:inset 0 0 0 2px var(--g);font-weight:700}
#pzb{position:relative;display:grid;grid-template-columns:repeat(8,minmax(0,1fr));aspect-ratio:1/1;width:100%;border-radius:4px;overflow:hidden;user-select:none;-webkit-user-select:none;margin-bottom:10px}
#pzb .pq{position:relative;min-width:0;min-height:0}
#pzb .pl{background:var(--lt)}#pzb .pd{background:var(--dk)}
#pzb .ps{background:rgba(255,235,60,.7)!important}
#pzb .ph{background:rgba(80,170,255,.65)!important}
#pzb .pt::after{content:'';position:absolute;left:35%;top:35%;width:30%;height:30%;border-radius:50%;background:rgba(20,20,20,.35);pointer-events:none}
#pzb .pc::after{content:'';position:absolute;inset:3%;border-radius:50%;box-shadow:inset 0 0 0 4px rgba(20,20,20,.38);pointer-events:none}
#pzb .pz-hint-arrow{position:absolute;inset:0;width:100%;height:100%;z-index:6;pointer-events:none;overflow:visible}#pzb img{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;filter:drop-shadow(0 1.5px 1.5px rgba(0,0,0,.4))}
#pzm{font-weight:700;min-height:22px}#pzm.ok{color:var(--g)}#pzm.no{color:#e5736f}
#pzi{color:var(--mut);font-size:14px;margin-top:4px;min-height:18px}
`;
const msg=(s,c='')=>{q('pzm').textContent=s;q('pzm').className=c};
const toSq=(r,c)=>flip?r*8+(7-c):(7-r)*8+c;
function load(a,b){
  // Hazır mat bulmacaları tamamen yereldir; internet yalnızca Lichess taktikleri için gerekir.
  offlineBlocked=false;lichessMode=false;lichessGame=null;
  t=a;n=b;done=false;busy=false;sel=null;hintSq=null;hintMove=null;hintStage=0;played=0;
  const [fen,ln,mi]=DATA[t][2][n];M=mi||3;pos=CH.parseFen(fen);line=ln.split(' ');flip=pos.side==='b';
  q('pzsel').value=integratedMode?'mix':(mixedMode?'mix':String(t));
  q('pznums').style.display=integratedMode?'none':'grid';
  msg((flip?'Siyah':'Beyaz')+' oynar ve '+(M===1?'tek hamlede':M+' hamlede')+' mat eder.');q('pzi').textContent='';
  const N=q('pznums');N.innerHTML='';
  for(let i=0;i<DATA[t][2].length;i++){const e=document.createElement('button');e.textContent=i+1;e.className=(i===n?'on ':'')+(solved.has(t+'-'+i)?'ok':'');e.dataset.a='pzn:'+i;N.appendChild(e)}
  q('pzc').textContent=solved.size+'/'+TOTAL+' çözüldü';
  draw();
}
function draw(){
  const B=q('pzb');B.innerHTML='';
  const tg=new Map();if(sel!==null&&!done&&!busy)for(const m of CH.legalMoves(pos))if(m.from===sel)tg.set(m.to,!!pos.b[m.to]);
  for(let r=0;r<8;r++)for(let c=0;c<8;c++){
    const s=toSq(r,c),p=pos.b[s],d=document.createElement('div');
    d.className='pq '+((r+c)%2?'pd':'pl')+(sel===s?' ps':'')+(hintSq===s?' ph':'')+(tg.has(s)?(tg.get(s)?' pc':' pt'):'');
    if(p){const i=document.createElement('img');i.alt='';i.src=ctx.PC+(p===p.toUpperCase()?'w':'b')+p.toUpperCase()+'.svg';d.appendChild(i)}
    d.dataset.a='pzs:'+r+','+c;B.appendChild(d);
  }
}
// k hamle içinde zorunlu mat kalıyor mu? (m hamlesinden sonra)
function forces(p,m,k){
  const p2=CH.applyMove(p,m);if(CH.isMate(p2))return true;if(k<2)return false;
  const reps=CH.legalMoves(p2);if(!reps.length)return false;
  return reps.every(r=>CH.mateIn(CH.applyMove(p2,r),k-1));
}
function reply(p2,k,stored){
  const reps=CH.legalMoves(p2);
  const hit=reps.find(r=>CH.uci(r)===stored);
  if(hit)return hit;
  return reps.find(r=>k>2&&!CH.mateIn(CH.applyMove(p2,r),k-2))||reps[0];
}
function tap(r,c){
  if(done||busy)return;
  const s=toSq(r,c),p=pos.b[s];hintSq=null;
  if(sel===null||(p&&CH.colorOf(p)===pos.side)){sel=(p&&CH.colorOf(p)===pos.side)?s:null;draw();return}
  const cands=CH.legalMoves(pos).filter(m=>m.from===sel&&m.to===s);
  if(!cands.length){sel=null;msg('Bu hamle yasal değil.','no');draw();return}
  const m=cands.find(x=>x.promo==='q')||cands[0];
  const k=M-played;
  if(!forces(pos,m,k)){sel=null;msg(M===1?'Bu hamle mat değil, tekrar dene.':played===0?'Bu hamle '+M+' hamlede matı zorlamıyor, tekrar dene.':'Bu hamle matı zorlamıyor, tekrar dene.','no');draw();return}
  const stored=line[played*2];const userUci=CH.uci(m);
  pos=CH.applyMove(pos,m);sel=null;
  const onLine=userUci===stored;
  played++;
  if(CH.isMate(pos)){draw();finish();return}
  msg('Doğru! Rakip cevap veriyor…','ok');draw();busy=true;
  setTimeout(()=>{
    const rep=reply(pos,M-played,onLine?line[played*2-1]:null);
    pos=CH.applyMove(pos,rep);busy=false;
    msg('Sıra sende: '+(M-played)+' hamlede mat.','');draw();
  },450);
}
function finish(){
  done=true;solved.add(t+'-'+n);try{localStorage.setItem(KEY,JSON.stringify([...solved]))}catch{}
  ctx.onSolved?.(`mate:${t}-${n}`);msg('Mat! Tebrikler.','ok');q('pzi').textContent=DATA[t][1]+(integratedMode?` · Karışık set ${mixedIndex+1}/220`:'');
  q('pzc').textContent=solved.size+'/'+TOTAL+' çözüldü';q('pznums').children[n].className='on ok';
}
function hint(){
  if(done||busy)return;const k=M-played;
  const m=CH.legalMoves(pos).find(x=>forces(pos,x,k));
  if(m){hintSq=m.from;sel=null;draw()}
  msg('İpucu: '+DATA[t][1],'');
}
function showOffline(){
  offlineBlocked=true;lichessMeta=null;lichessMode=false;lichessGame=null;done=true;busy=false;sel=null;hintSq=null;
  q('pzb').innerHTML='';q('pznums').innerHTML='';
  msg('Bu bölüm için internet bağlantısı gerekli.','no');
  q('pzi').textContent='Bağlantını açıp yeniden dene.';
}
function uciOf(m){return m.from+m.to+(m.promotion||'')}
function drawLichess(){
  const B=q('pzb');B.innerHTML='';
  const board=lichessGame.board();
  const targets=new Map();
  if(sel!==null&&!done&&!busy){
    const from=CH.sqName(sel);
    for(const m of lichessGame.moves({square:from,verbose:true}))targets.set(CH.sqIdx(m.to),!!m.captured);
  }
  for(let r=0;r<8;r++)for(let c=0;c<8;c++){
    const rr=flip?7-r:r,cc=flip?7-c:c;
    const sq=String.fromCharCode(97+cc)+(8-rr),idx=CH.sqIdx(sq),piece=board[rr][cc],d=document.createElement('div');
    d.className='pq '+((r+c)%2?'pd':'pl')+(sel===idx?' ps':'')+(hintSq===idx?' ph':'')+(targets.has(idx)?(targets.get(idx)?' pc':' pt'):'');
    if(piece){const im=document.createElement('img');im.alt='';im.src=ctx.PC+(piece.color==='w'?'w':'b')+piece.type.toUpperCase()+'.svg';d.appendChild(im)}
    d.dataset.a='pzs:'+r+','+c;B.appendChild(d);
  }
  if(hintStage>=2&&hintMove){
    const coord=sq=>{const f=sq.charCodeAt(0)-97,rank=Number(sq[1])-1;const col=flip?7-f:f;const row=flip?rank:7-rank;return {x:(col+.5)*100,y:(row+.5)*100};};
    const a=coord(hintMove.from),b=coord(hintMove.to);
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('class','pz-hint-arrow');svg.setAttribute('viewBox','0 0 800 800');svg.setAttribute('aria-hidden','true');
    svg.innerHTML=`<defs><marker id="pzHintArrowHead" markerWidth="7" markerHeight="7" refX="5.5" refY="3.5" orient="auto" markerUnits="strokeWidth"><path d="M0,0 L7,3.5 L0,7 Z" fill="#1687ff"/></marker></defs><line x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}" stroke="#1687ff" stroke-width="13" stroke-linecap="round" marker-end="url(#pzHintArrowHead)" opacity=".95"/>`;
    B.appendChild(svg);
  }
}
function finishLichess(){
  done=true;busy=false;ctx.onSolved?.(`lichess:${lichessMeta?.id||lichessMeta?.fen||Date.now()}`);msg('Doğru! Bulmaca tamamlandı.','ok');
  const themes=(lichessMeta?.themes||[]).join(' · ');
  q('pzi').textContent=`${integratedMode?`Karışık set ${mixedIndex+1}/220 · `:''}Taktik ${lichessProgress()}/135 • ${lichessMeta?.rating||'—'} puan • ${themes||'Taktik bulmacası'}`;
  drawLichess();
}
function playLichessUser(r,c){
  if(done||busy||!lichessGame)return;
  const rr=flip?7-r:r,cc=flip?7-c:c,sq=String.fromCharCode(97+cc)+(8-rr),idx=CH.sqIdx(sq),piece=lichessGame.get(sq);
  if(sel===null){if(piece&&piece.color===lichessGame.turn()){sel=idx;drawLichess()}return;}
  const from=CH.sqName(sel),candidates=lichessGame.moves({square:from,verbose:true}),mv=candidates.find(m=>m.to===sq);
  if(!mv){sel=(piece&&piece.color===lichessGame.turn())?idx:null;msg('Bu hamle yasal değil.','no');drawLichess();return;}
  const expected=lichessSolution[lichessIndex];
  const actual=uciOf(mv);
  if(actual!==expected){sel=null;msg('Bu hamle doğru çözüm değil, tekrar dene.','no');drawLichess();return;}
  lichessGame.move({from:mv.from,to:mv.to,promotion:mv.promotion||'q'});lichessIndex++;sel=null;hintSq=null;hintMove=null;hintStage=0;
  if(lichessIndex>=lichessSolution.length){finishLichess();return;}
  busy=true;msg('Doğru hamle! Rakibin cevabı…','ok');drawLichess();
  setTimeout(()=>{
    if(!navigator.onLine){showOffline();return;}
    const reply=lichessSolution[lichessIndex];
    try{const replyMove={from:reply.slice(0,2),to:reply.slice(2,4)};if(reply[4])replyMove.promotion=reply[4];lichessGame.move(replyMove);lichessIndex++;}
    catch{busy=false;msg('Bulmaca hamlesi yüklenemedi. Sonrakine geç.','no');return;}
    busy=false;
    if(lichessIndex>=lichessSolution.length){finishLichess();return;}
    msg('Sıra sende. Doğru hamleyi bul.');drawLichess();
  },420);
}
function prepareOnlinePuzzle(item){
  const p=item?.puzzle,g=item?.game;
  if(!p||!g?.pgn||!Array.isArray(p.solution)||!p.solution.length||!p.id)return null;
  const themes=Array.isArray(p.themes)?p.themes:[];
  if(themes.some(x=>/^mate(?:In\d+)?$/i.test(x)))return null;
  const seen=activeLichessSeen();
  if(seen.has(p.id))return null;
  const replay=new LichessChess();
  replay.loadPgn(g.pgn);
  const hist=replay.history({verbose:true});
  const ply=Math.max(0,Math.min(Number(p.initialPly)||0,hist.length));
  while(replay.history().length>ply)replay.undo();
  const candidate=new LichessChess(replay.fen());
  if(candidate.isGameOver())return null;
  return {game:candidate,solution:p.solution.slice(),meta:{id:p.id,rating:p.rating,themes}};
}
async function fetchOnlineBatch(){
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),15000);
  try{
    // Önce Lichess toplu bulmaca servisini dene.
    const res=await fetch('https://lichess.org/api/puzzle/batch/mix?nb=50&difficulty=normal',{
      headers:{Accept:'application/json'},cache:'no-store',signal:controller.signal
    });
    if(!res.ok)throw new Error('Toplu bulmaca sunucusu: '+res.status);
    const data=await res.json();
    if(!Array.isArray(data?.puzzles))throw new Error('Toplu bulmaca verisi okunamadı');
    lichessQueue.push(...data.puzzles);
  }catch(batchError){
    // Toplu servis başarısızsa tekil resmi Lichess uç noktasına geri dön.
    const fallbackController=new AbortController();
    const fallbackTimeout=setTimeout(()=>fallbackController.abort(),15000);
    try{
      const fallback=await fetch('https://lichess.org/api/puzzle/next?difficulty=normal',{
        headers:{Accept:'application/json'},cache:'no-store',signal:fallbackController.signal
      });
      if(!fallback.ok)throw new Error('Alternatif bulmaca sunucusu: '+fallback.status);
      const item=await fallback.json();
      if(!item?.puzzle?.id||!item?.game?.pgn||!Array.isArray(item?.puzzle?.solution)){
        throw new Error('Alternatif bulmaca verisi eksik');
      }
      lichessQueue.push(item);
    }catch(fallbackError){
      throw new Error((batchError?.message||'Toplu servis hatası')+'; '+(fallbackError?.message||'Alternatif servis hatası'));
    }finally{clearTimeout(fallbackTimeout)}
  }finally{clearTimeout(timeout)}
}
async function loadLichess(fromMixed=false){
  if(fromMixed)integratedMode=true;
  if(!navigator.onLine){showOffline();return;}
  offlineBlocked=false;lichessMode=true;lichessGame=null;done=true;busy=true;sel=null;hintSq=null;hintMove=null;hintStage=0;flip=false;
  q('pzsel').value=integratedMode?'mix':'lichess';q('pznums').innerHTML='';q('pznums').style.display='none';q('pzb').innerHTML='';lichessMeta=null;
  if(lichessProgress()>=LICHESS_TARGET){showLichessComplete();return;}
  msg('Çevrimiçi taktik getiriliyor…');
  q('pzi').textContent=`85 mat + 135 çevrimiçi taktik · ${lichessProgress()+1}/${LICHESS_TARGET}`;
  let lastError=null,prepared=null;
  // Batch endpoint returns up to 50 random puzzles per request; only non-mate themes are used.
  for(let batchTry=0;batchTry<4&&!prepared;batchTry++){
    if(!lichessQueue.length){
      try{await fetchOnlineBatch()}
      catch(err){lastError=err;break}
    }
    while(lichessQueue.length&&!prepared){
      const item=lichessQueue.shift();
      try{prepared=prepareOnlinePuzzle(item)}
      catch(err){lastError=err}
    }
  }
  if(!prepared){
    busy=false;done=true;
    msg(lastError?'Bağlantı kurulamadı veya bulmaca verisi okunamadı.':'Yeni taktik bulunamadı. Tekrar dene.','no');
    q('pzi').textContent=`İlerleme: ${lichessProgress()}/135. İnternet bağlantısını kontrol edip yeniden dene.`;
    if(lastError)console.warn('Online puzzle:',lastError);
    return;
  }
  lichessGame=prepared.game;lichessSolution=prepared.solution;lichessIndex=0;lichessMeta=prepared.meta;
  const seen=activeLichessSeen();seen.add(lichessMeta.id);saveLichessSeen();
  const firstFrom=lichessSolution[0]?.slice(0,2);const solverPiece=firstFrom?lichessGame.get(firstFrom):null;flip=(solverPiece?.color||lichessGame.turn())==='b';done=false;busy=false;sel=null;hintSq=null;hintMove=null;hintStage=0;hintMove=null;hintStage=0;
  msg(`Çevrimiçi taktik · ${lichessMeta.rating||'—'} puan`);
  q('pzi').textContent=`${integratedMode?`Karışık set ${mixedIndex+1}/220 · `:''}Taktik ${lichessProgress()}/135 · ${(lichessMeta.themes||[]).join(' · ')||'Karışık taktik'}`;
  drawLichess();
}
function loadRandom(){let nt=t,nn=n;for(let tries=0;tries<8&&nt===t&&nn===n;tries++){nt=Math.floor(Math.random()*DATA.length);nn=Math.floor(Math.random()*DATA[nt][2].length)}load(nt,nn)}
function next(){
  // Yerel mat bulmacaları çevrimdışı da oynanabilir; yalnızca Lichess taktikleri ağ ister.
  if(lichessMode){if(!navigator.onLine){showOffline();return}loadLichess();return}
  if(integratedMode){if(!navigator.onLine){startOfflineLocalMode();return}nextMixed();return}
  if(mixedMode){loadRandom();return}
  n<DATA[t][2].length-1?load(t,n+1):load((t+1)%DATA.length,0)
}
function startOfflineLocalMode(){
  integratedMode=false;lichessMode=false;mixedMode=true;offlineBlocked=false;
  lichessGame=null;lichessMeta=null;done=false;busy=false;hintSq=null;hintMove=null;hintStage=0;
  q('pzsel').value='mix';
  q('pznums').style.display='';
  msg('Çevrimdışısın: hazır mat bulmacaları oynanabilir. Çevrimiçi taktikler internet gerektirir.','ok');
  q('pzi').textContent='85 hazır mat bulmacası çevrimdışı kullanılabilir.';
  loadRandom();
}
export function initPuzzles(c){
  ctx=c;
  const st=document.createElement('style');st.textContent=css;document.head.appendChild(st);
  const sel2=q('pzsel');
  const mix=document.createElement('option');mix.value='mix';mix.textContent='Karışık — 220 bulmaca (85 mat + 135 taktik)';sel2.appendChild(mix);
  const lich=document.createElement('option');lich.value='lichess';lich.textContent='Çevrimiçi — 135 taktik bulmacası';sel2.appendChild(lich);
  DATA.forEach((d,i)=>{const o=document.createElement('option');o.value=i;o.textContent=(i+1)+'. '+d[0];sel2.appendChild(o)});
  sel2.onchange=e=>{if(e.target.value==='mix'){if(!navigator.onLine){startOfflineLocalMode();return;}beginMixed();return;}integratedMode=false;if(e.target.value==='lichess'){mixedMode=false;loadLichess();return;}lichessMode=false;mixedMode=false;load(+e.target.value,0)};
  document.addEventListener('click',e=>{
    const b=e.target.closest('[data-a^="pz"]');if(!b)return;
    const [a,v]=b.dataset.a.split(':');
    if(a==='pzn')load(t,+v);
    else if(a==='pzs'){const[r,cc]=v.split(',').map(Number);if(lichessMode){if(!navigator.onLine){showOffline();return;}playLichessUser(r,cc)}else tap(r,cc)}
    else if(a==='pznext')next();
    else if(a==='pzhint'){if(lichessMode){if(!navigator.onLine){showOffline();return;}if(lichessGame&&!done){const u=lichessSolution[lichessIndex];if(u){hintMove={from:u.slice(0,2),to:u.slice(2,4)};hintSq=CH.sqIdx(hintMove.from);hintStage=Math.min(2,hintStage+1);drawLichess();msg(hintStage===1?'İpucu: Mavi işaretli taşı seç.':'İpucu: Ok yönündeki kareye oyna.');}}}else hint();}
  });
}
// Günün bulmacası: gün anahtarından (YYYY-AA-GG) deterministik olarak 85 hazır mat bulmacasından biri seçilir.
export function dailyPuzzle(dayKey){
  let h=0;for(const ch of String(dayKey))h=(h*31+ch.charCodeAt(0))>>>0;
  const flat=[];DATA.forEach((d,a)=>d[2].forEach((_,b)=>flat.push([a,b])));
  const [a,b]=flat[h%flat.length];const [fen,,mi]=DATA[a][2][b];
  return {t:a,n:b,fen,mateIn:mi||3,side:(fen.split(' ')[1]||'w'),id:`mate:${a}-${b}`,name:DATA[a][0]};
}
export function openPuzzleAt(a,b){
  ctx.show('pz');integratedMode=false;mixedMode=false;lichessMode=false;load(a,b);
}
export function openPuzzles(){
  ctx.show('pz');
  if(!navigator.onLine){startOfflineLocalMode();return;}
  if(!mixedQueue.length){beginMixed();}else if(!pos&&!lichessGame){startMixedCurrent();}
}
window.addEventListener('offline',()=>{
  if(!document.getElementById('pz')||document.getElementById('pz').classList.contains('hide'))return;
  if(lichessMode)showOffline();
  else if(integratedMode)startOfflineLocalMode();
  // Tekil yerel mat bulmacasını kapatma; mevcut konum çevrimdışı da oynanabilir.
});
