const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });
const PORT = process.env.PORT || 3000;

app.use(express.static("public"));
app.get("/", (req, res) => res.sendFile(__dirname + "/public/index.html"));
app.get("/health", (_req, res) => res.json({ ok: true, game: "BABKA 5.0" }));

const MAP = [
 "##################",
 "#P....#.....#....#",
 "#.##..#.....#....#",
 "#....##..........#",
 "###..#....##..##.#",
 "#....#..........#",
 "#.####....####..#",
 "#......#........#",
 "#..##..#..##....#",
 "#......#........#",
 "###.####..####..##",
 "#...............#",
 "#....#......#...#",
 "#....#..........#",
 "#....####.####..#",
 "#................#",
 "##################"
];
const W = MAP[0].length, H = MAP.length, MAX_PLAYERS = 2;
const rooms = new Map();
const names = ["Гравець 1", "Гравець 2"];

const ITEMS = [
  {id:"frontkey", x:5,y:2, label:"Ключ дверей", icon:"🗝️"},
  {id:"carkey",   x:15,y:3, label:"Ключ авто",   icon:"🔑"},
  {id:"crowbar",  x:3,y:8, label:"Монтування",  icon:"🔧"},
  {id:"gas",      x:11,y:11,label:"Каністра",   icon:"⛽"}
];

const HIDES = [{x:2,y:6},{x:14,y:8},{x:7,y:12}];
const PATROL = [
  {x:9.5,y:5.5},{x:14.5,y:2.5},{x:15.5,y:9.5},
  {x:12.5,y:14.5},{x:5.5,y:14.5},{x:2.5,y:10.5},{x:3.5,y:3.5}
];

function code(){ return crypto.randomBytes(3).toString("hex").toUpperCase(); }

function tileBlocked(x,y){
  const tx=Math.floor(x), ty=Math.floor(y);
  return tx<0||ty<0||tx>=W||ty>=H||MAP[ty][tx]==="#";
}

function makeRoom(id, hostId){
  return {
    id, hostId, players:{},
    items:ITEMS.map(i=>({...i,taken:false})),
    granny:{x:9.5,y:5.5,state:"patrol",patrol:0,target:null,alert:0},
    started:false, ended:false, winner:null, created:Date.now()
  };
}

function publicState(r){
  return {
    code:r.id,
    started:r.started,
    ended:r.ended,
    winner:r.winner,
    hostId:r.hostId,
    playersCount:Object.keys(r.players).length,
    players:Object.values(r.players).map(p=>({
      id:p.id, name:p.name, x:p.x, y:p.y,
      hidden:p.hidden, items:p.items
    })),
    items:r.items.map(i=>({
      id:i.id, x:i.x, y:i.y,
      label:i.label, icon:i.icon, taken:i.taken
    })),
    granny:{x:r.granny.x, y:r.granny.y, state:r.granny.state},
    map:MAP
  };
}

function emitRoom(r){ io.to(r.id).emit("state", publicState(r)); }

function pathStep(from,to){
  const sx=Math.floor(from.x), sy=Math.floor(from.y);
  const gx=Math.floor(to.x), gy=Math.floor(to.y);
  const q=[[sx,sy]], prev=new Map([[sx+","+sy,null]]);
  const dirs=[[1,0],[-1,0],[0,1],[0,-1]];
  while(q.length){
    const [x,y]=q.shift();
    if(x===gx&&y===gy) break;
    for(const [dx,dy] of dirs){
      const nx=x+dx, ny=y+dy, k=nx+","+ny;
      if(tileBlocked(nx+.5,ny+.5)||prev.has(k)) continue;
      prev.set(k,x+","+y);
      q.push([nx,ny]);
    }
  }
  let k=gx+","+gy;
  if(!prev.has(k)) return null;
  const route=[];
  while(k){
    const [x,y]=k.split(",").map(Number);
    route.push({x:x+.5,y:y+.5});
    k=prev.get(k);
  }
  route.reverse();
  return route[1]||route[0];
}

function dist(a,b){ return Math.hypot(a.x-b.x,a.y-b.y); }

function updateGranny(r,dt){
  const g=r.granny, ps=Object.values(r.players).filter(p=>!p.hidden);
  let visible=null;
  for(const p of ps){
    if(dist(g,p)<6.5){ visible=p; break; }
  }
  if(visible){
    g.state="chase";
    g.target={x:visible.x,y:visible.y};
    g.alert=4;
  } else if(g.state==="chase"){
    g.alert-=dt;
    if(g.alert<=0) g.state="search";
  }
  if(g.state==="search"&&g.target&&dist(g,g.target)<.35){
    g.state="patrol"; g.target=null;
  }
  if(g.state==="patrol"){
    const t=PATROL[g.patrol];
    g.target={x:t.x,y:t.y};
    if(dist(g,g.target)<.3) g.patrol=(g.patrol+1)%PATROL.length;
  }
  if(g.state==="search"&&!g.target) g.state="patrol";

  if(g.target){
    const n=pathStep(g,g.target);
    if(n){
      const dx=n.x-g.x, dy=n.y-g.y;
      const m=Math.hypot(dx,dy)||1;
      const s=g.state==="chase"?1.35:.7;
      g.x+=dx/m*s*dt;
      g.y+=dy/m*s*dt;
    }
  }

  for(const p of Object.values(r.players)){
    if(!p.hidden&&dist(g,p)<.45){
      r.ended=true; r.winner="granny";
      io.to(r.id).emit("ended",{
        winner:"granny",
        message:"Бабка спіймала команду!"
      });
    }
  }
}

io.on("connection", socket=>{
  console.log("connect", socket.id);

  socket.on("createRoom", ({name}={})=>{
    let id=code();
    while(rooms.has(id)) id=code();
    const r=makeRoom(id,socket.id);
    rooms.set(id,r);

    r.players[socket.id]={
      id:socket.id,
      name:String(name||names[0]).slice(0,16),
      x:1.5, y:1.5, hidden:false, items:[]
    };

    socket.join(id);
    socket.data.room=id;

    socket.emit("joined",{code:id,host:true,hostId:r.hostId});
    emitRoom(r);
    setTimeout(()=>emitRoom(r),150);
  });

  socket.on("joinRoom", ({code:raw,name}={})=>{
    const id=String(raw||"").trim().toUpperCase();
    const r=rooms.get(id);
    if(!r) return socket.emit("errorMessage","Такої кімнати не знайдено.");
    if(Object.keys(r.players).length>=MAX_PLAYERS)
      return socket.emit("errorMessage","У кімнаті вже 2 гравці.");
    if(r.started) return socket.emit("errorMessage","Гра вже почалася.");

    r.players[socket.id]={
      id:socket.id,
      name:String(name||names[1]).slice(0,16),
      x:2.5, y:1.5, hidden:false, items:[]
    };
    socket.join(id);
    socket.data.room=id;

    socket.emit("joined",{code:id,host:false,hostId:r.hostId});
    io.to(id).emit("notice","Друг приєднався! Можна починати.");

    emitRoom(r);
    setTimeout(()=>emitRoom(r),150);
    setTimeout(()=>emitRoom(r),400);
  });

  socket.on("startGame", ()=>{
    const r=rooms.get(socket.data.room);
    if(!r||r.hostId!==socket.id) return;
    if(Object.keys(r.players).length!==2)
      return socket.emit("errorMessage","Потрібно дочекатися другого гравця.");
    r.started=true;
    io.to(r.id).emit("gameStarted");
    emitRoom(r);
  });

  socket.on("move", ({dx,dy,running}={})=>{
    const r=rooms.get(socket.data.room);
    if(!r||!r.started||r.ended) return;
    const p=r.players[socket.id];
    if(!p||p.hidden) return;
    dx=Math.max(-1,Math.min(1,Number(dx)||0));
    dy=Math.max(-1,Math.min(1,Number(dy)||0));
    const mag=Math.hypot(dx,dy)||1;
    dx/=mag; dy/=mag;
    const speed=running?2.7:1.7;
    const step=speed*.09;
    const nx=p.x+dx*step, ny=p.y+dy*step;
    if(!tileBlocked(nx,p.y)) p.x=nx;
    if(!tileBlocked(p.x,ny)) p.y=ny;
    if(running){
      r.granny.state="investigate";
      r.granny.target={x:p.x,y:p.y};
      r.granny.alert=3;
    }
  });

  socket.on("interact", ({itemId}={})=>{
    const r=rooms.get(socket.data.room);
    if(!r||!r.started||r.ended) return;
    const p=r.players[socket.id];
    if(!p||p.hidden) return;

    const it=r.items.find(i=>i.id===itemId&&!i.taken);
    if(it&&dist(p,{x:it.x+.5,y:it.y+.5})<1.0){
      it.taken=true;
      p.items.push(it.id);
      socket.emit("notice","Підібрано: "+it.label);
      emitRoom(r);
      return;
    }

    const nearExit=dist(p,{x:16.5,y:15.5})<1.3;
    if(nearExit){
      const hasKey=p.items.includes("frontkey") ||
        Object.values(r.players).some(q=>q.items.includes("frontkey"));
      if(hasKey){
        r.ended=true; r.winner="players";
        io.to(r.id).emit("ended",{
          winner:"players",
          message:"Ви разом вибралися з будинку!"
        });
      } else {
        socket.emit("notice","Потрібен ключ від головних дверей.");
      }
    } else {
      socket.emit("notice","Підійди ближче до предмета або виходу.");
    }
  });

  socket.on("toggleHide", ()=>{
    const r=rooms.get(socket.data.room);
    if(!r||!r.started||r.ended) return;
    const p=r.players[socket.id];
    if(!p) return;

    if(p.hidden){
      p.hidden=false; p.hideSpot=null;
      socket.emit("notice","Ти виліз зі схованки.");
    } else {
      const tx=Math.floor(p.x), ty=Math.floor(p.y);
      if(HIDES.some(h=>h.x===tx&&h.y===ty)){
        p.hidden=true; p.hideSpot={x:tx,y:ty};
        socket.emit("notice","Ти сховався.");
      } else {
        socket.emit("notice","Підійди до позначеної схованки.");
      }
    }
    emitRoom(r);
  });

  socket.on("dropItem", ({itemId}={})=>{
    const r=rooms.get(socket.data.room);
    if(!r||!r.started) return;
    const p=r.players[socket.id];
    if(!p) return;
    const i=p.items.indexOf(itemId);
    if(i<0) return;
    p.items.splice(i,1);
    const def=ITEMS.find(x=>x.id===itemId);
    if(def){
      const spot={x:Math.floor(p.x),y:Math.floor(p.y)};
      r.items.push({...def,x:spot.x,y:spot.y,taken:false});
    }
    r.granny.state="investigate";
    r.granny.target={x:p.x,y:p.y};
    r.granny.alert=4;
    emitRoom(r);
  });

  socket.on("disconnect", ()=>{
    console.log("disconnect", socket.id);
    const id=socket.data.room;
    const r=rooms.get(id);
    if(!r) return;
    delete r.players[socket.id];
    io.to(id).emit("notice","Гравець від'єднався.");
    if(!Object.keys(r.players).length) rooms.delete(id);
    else emitRoom(r);
  });
});

setInterval(()=>{
  const now=Date.now();
  for(const r of rooms.values()){
    if(r.started&&!r.ended){
      updateGranny(r,.1);
      emitRoom(r);
    }
    if(now-r.created>6*60*60*1000) rooms.delete(r.id);
  }
},100);

server.listen(PORT, ()=>console.log("BABKA 5.0 server listening on "+PORT));
