const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static("public"));

const rooms = new Map();
const PORT = process.env.PORT || 3000;
const SUITS = ["♠", "♥", "♣", "♦"];
const RANKS = ["2","3","4","5","6","7","8","9","10","J","Q","K","A"];

function makeDeck() {
  const deck = [];
  for (const suit of SUITS) for (let n = 2; n <= 14; n++) {
    deck.push({ suit, n, label: n <= 10 ? String(n) : ({11:"J",12:"Q",13:"K",14:"A"}[n]) });
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}
function roomCode() {
  let code;
  do { code = String(100000 + crypto.randomInt(900000)); } while (rooms.has(code));
  return code;
}
function rankHand(cards) {
  const vals = cards.map(c => c.n).sort((a,b) => b-a);
  const flush = cards.every(c => c.suit === cards[0].suit);
  const counts = {};
  vals.forEach(v => counts[v] = (counts[v] || 0) + 1);
  const groups = Object.entries(counts).map(([v,c]) => [c, Number(v)]).sort((a,b) => b[0]-a[0] || b[1]-a[1]);
  const straight = (vals[0]-vals[1]===1 && vals[1]-vals[2]===1) ||
                  (vals[0]===14 && vals[1]===3 && vals[2]===2);
  const highStraight = vals[0]===14 && vals[1]===3 && vals[2]===2 ? 3 : vals[0];
  if (groups[0][0]===3) return [6, groups[0][1]];
  if (straight && flush) return [5, highStraight];
  if (flush) return [4, ...vals];
  if (straight) return [3, highStraight];
  if (groups[0][0]===2) return [2, groups[0][1], groups[1][1]];
  return [1, ...vals];
}
function compareHands(a,b) {
  const x=rankHand(a), y=rankHand(b);
  for(let i=0;i<Math.max(x.length,y.length);i++) {
    if((x[i]||0)!==(y[i]||0)) return (x[i]||0)-(y[i]||0);
  }
  return 0;
}
function handName(cards) {
  const r=rankHand(cards)[0];
  return ["","单张","对子","顺子","金花","顺金","豹子"][r];
}
function publicRoom(room) {
  return {
    code: room.code, status: room.status, pot: room.pot, currentBet: room.currentBet,
    turn: room.players[room.turn]?.id || null, dealer: room.players[room.dealer]?.id || null,
    players: room.players.map(p => ({
      id:p.id, name:p.name, chips:p.chips, folded:p.folded, ready:p.ready,
      bet:p.bet, seen:p.seen, isHost:p.id===room.host,
      cards: room.status==="playing" && p.id===room.players[room.turn]?.id ? p.cards : undefined
    })),
    myCards: null, message: room.message || ""
  };
}
function emitRoom(room) {
  for (const p of room.players) {
    const data = publicRoom(room);
    const me = room.players.find(x=>x.id===p.id);
    data.myCards = room.status==="playing" && me ? me.cards : null;
    data.myId = p.id;
    io.to(p.id).emit("room:update", data);
  }
}
function nextActive(room, from) {
  for(let step=1;step<=room.players.length;step++) {
    const i=(from+step)%room.players.length;
    if(!room.players[i].folded && room.players[i].chips>=0) return i;
  }
  return from;
}
function activePlayers(room) { return room.players.filter(p=>!p.folded); }
function finishRound(room, winner) {
  winner.chips += room.pot;
  room.message = `${winner.name} 赢得底池 ${room.pot} 虚拟筹码`;
  room.pot=0; room.status="finished"; room.turn=-1;
  emitRoom(room);
}
function advance(room) {
  const alive=activePlayers(room);
  if(alive.length===1) return finishRound(room,alive[0]);
  room.turn=nextActive(room,room.turn);
  emitRoom(room);
}
function startGame(room) {
  if(room.players.length<2) return;
  const deck=makeDeck();
  room.status="playing"; room.deck=deck; room.pot=0; room.currentBet=10;
  room.players.forEach(p=>{
    p.cards=[deck.pop(),deck.pop(),deck.pop()];
    p.folded=false; p.seen=false; p.bet=0; p.ready=false;
    p.chips=Math.max(p.chips,100);
  });
  room.dealer=(room.dealer+1)%room.players.length;
  room.turn=room.dealer;
  room.message="新一局开始，每位玩家初始下注 10";
  room.players.forEach(p=>{p.chips-=10;p.bet=10;room.pot+=10;});
  emitRoom(room);
}
io.on("connection", socket=>{
  socket.on("room:create", ({name})=>{
    const code=roomCode(), playerName=String(name||"玩家").trim().slice(0,16)||"玩家";
    const room={code,host:socket.id,players:[{id:socket.id,name:playerName,chips:1000,folded:false,ready:false,bet:0,seen:false,cards:[]}],
      status:"lobby",pot:0,currentBet:0,turn:-1,dealer:-1,message:"等待好友加入"};
    rooms.set(code,room); socket.join(code); socket.data.room=code; emitRoom(room);
  });
  socket.on("room:join", ({code,name})=>{
    const room=rooms.get(String(code||"").trim());
    if(!room) return socket.emit("error:msg","房间不存在，请检查房间号");
    if(room.status==="playing") return socket.emit("error:msg","本局正在进行，请等下一局");
    if(room.players.length>=9) return socket.emit("error:msg","房间已满（最多 9 人）");
    if(room.players.some(p=>p.id===socket.id)) return;
    room.players.push({id:socket.id,name:String(name||"玩家").trim().slice(0,16)||"玩家",chips:1000,folded:false,ready:false,bet:0,seen:false,cards:[]});
    socket.join(room.code); socket.data.room=room.code; room.message="好友已加入";
    emitRoom(room);
  });
  socket.on("game:start",()=>{
    const room=rooms.get(socket.data.room); if(!room) return;
    if(socket.id!==room.host) return socket.emit("error:msg","只有房主可以开始游戏");
    if(room.status==="playing") return;
    if(room.players.length<2) return socket.emit("error:msg","至少需要 2 位玩家");
    startGame(room);
  });
  socket.on("game:action",({action,amount})=>{
    const room=rooms.get(socket.data.room); if(!room||room.status!=="playing") return;
    const p=room.players[room.turn]; if(!p||p.id!==socket.id) return socket.emit("error:msg","还没轮到你");
    if(action==="fold"){p.folded=true;room.message=`${p.name} 弃牌`;advance(room);return;}
    if(action==="see"){p.seen=true;room.message=`${p.name} 看了牌`;advance(room);return;}
    if(action==="call"||action==="raise"){
      const multiplier=p.seen?2:1;
      const target=action==="raise" ? Math.max(room.currentBet+10,Number(amount)||room.currentBet+10) : room.currentBet;
      const due=Math.max(0,target-p.bet)*multiplier;
      if(due>p.chips) return socket.emit("error:msg","虚拟筹码不足");
      p.chips-=due;p.bet+=target-p.bet;room.pot+=due;
      if(action==="raise") room.currentBet=target;
      room.message=`${p.name} ${action==="raise"?"加注":"跟注"} ${due}`;
      advance(room);return;
    }
    if(action==="compare"){
      const opponents=room.players.filter(x=>x.id!==p.id&&!x.folded);
      if(!opponents.length) return;
      const target=opponents[0];
      const cost=(p.seen?2:1)*room.currentBet;
      if(p.chips<cost) return socket.emit("error:msg","虚拟筹码不足");
      p.chips-=cost;room.pot+=cost;
      const winner=compareHands(p.cards,target.cards)>=0?p:target;
      const loser=winner===p?target:p; loser.folded=true;
      room.message=`${p.name} 与 ${target.name} 比牌：${winner.name} 获胜`;
      advance(room);return;
    }
  });
  socket.on("game:next",()=>{
    const room=rooms.get(socket.data.room); if(!room||room.status!=="finished") return;
    if(socket.id!==room.host) return socket.emit("error:msg","只有房主可以开始下一局");
    startGame(room);
  });
  socket.on("disconnect",()=>{
    const code=socket.data.room, room=rooms.get(code); if(!room) return;
    room.players=room.players.filter(p=>p.id!==socket.id);
    if(!room.players.length){rooms.delete(code);return;}
    if(room.host===socket.id) room.host=room.players[0].id;
    if(room.status==="playing" && room.players[room.turn]?.id===socket.id) room.turn=nextActive(room,room.turn);
    emitRoom(room);
  });
});
server.listen(PORT, "0.0.0.0", () => console.log(`Poker Club running on port ${PORT}`));

// Keepalive ping: helps detect stale sockets. Active WebSocket clients should
// reconnect after a platform restart; room state is in-memory in this MVP.
const heartbeat = setInterval(() => {
  for (const socket of io.sockets.sockets.values()) {
    if (socket.connected) socket.emit("server:ping", Date.now());
  }
}, 25000);
server.on("close", () => clearInterval(heartbeat));
