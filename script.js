document.addEventListener("DOMContentLoaded",function(){
  var nav=document.getElementById("nav"),btn=document.getElementById("menuBtn");
  if(btn)btn.onclick=function(){nav.classList.toggle("open")};

  var gEl=document.getElementById("prodGrid");
  if(gEl){
    var P=[
    ["Wall Care and Paint","ConFixed PuttyMax","Wall putty for a smooth, even base before painting."],
    ["Wall Care and Paint","ConFixed PuttyAlpha","Wall putty for a clean, durable finish."],
    ["Wall Care and Paint","ConFixed CementPaint","Cement-based paint for exterior and rough surfaces."],
    ["Tile and Stone Fixing","TileBond- Pro","Tile adhesive for dependable everyday fixing."],
    ["Tile and Stone Fixing","Tilebond- Max","High-strength adhesive for demanding tile and stone work."],
    ["Tile and Stone Fixing","ConFixed TileGrout","Grout for neat, uniform tile joints."],
    ["Tile and Stone Fixing","ConFixed EpoGrout 3K","Three-component epoxy grout for durable joints."],
    ["Tile and Stone Fixing","ConFixed EpoGrout glow","Epoxy grout with a glow effect for decorative designs."],
    ["Waterproofing","ConFixed SBR Latex","Latex additive for waterproofing and bonding."],
    ["Waterproofing","ConFixed DampCare","Protection against dampness on walls."],
    ["Waterproofing","ConFixed RoofCoat","Waterproof coating for roofs and terraces."],
    ["Tile and Stone Care","ConFixed TileCare","Care product for tile cleaning and upkeep."],
    ["Tile and Stone Care","ConFixed StoneCare","Care product for natural stone surfaces."],
    ["Tools and Accessories","ConFixed NotchTrowel","Notched trowel for even adhesive spreading."],
    ["Tools and Accessories","ConFixed tile leveling wedges and clips","Leveling system for flat, lippage-free tiling."],
    ["Tools and Accessories","ConFixed RubberMallet","Rubber mallet for setting tiles without damage."],
    ["Tools and Accessories","ConFixed TileSpacer","Spacers for consistent joint widths."],
    ["Tools and Accessories","ConFixed PuttyScraper","Scraper for applying and finishing putty."]];
    var fEl=document.getElementById("filters"),cats=["All"];
    P.forEach(function(p){if(cats.indexOf(p[0])<0)cats.push(p[0])});
    function render(c){
      gEl.innerHTML="";
      P.forEach(function(p){
        if(c!=="All"&&p[0]!==c)return;
        var d=document.createElement("div");d.className="card";var pw=document.createElement("div");pw.className="pimg-wrap";var pt=document.createElement("span");pt.className="ph";pt.textContent="ConFixed";pw.appendChild(pt);d.appendChild(pw);
        var t=document.createElement("span");t.className="tag";t.textContent=p[0];
        var h=document.createElement("h3");h.textContent=p[1];
        var s=document.createElement("p");s.textContent=p[2];
        var a=document.createElement("a");a.className="enq";a.target="_blank";a.rel="noopener";
        a.href="https://wa.me/918001513568?text="+encodeURIComponent("Hello ConFixed, I want to enquire about "+p[1]);
        a.textContent="Enquire on WhatsApp \u2192";
        d.appendChild(t);d.appendChild(h);d.appendChild(s);d.appendChild(a);gEl.appendChild(d);
      });
      Array.prototype.forEach.call(fEl.children,function(b){b.classList.toggle("on",b.textContent===c)});
    }
    cats.forEach(function(c){var b=document.createElement("button");b.textContent=c;b.onclick=function(){render(c)};fEl.appendChild(b)});
    render("All");
  }

  var cf=document.getElementById("contactForm");
  if(cf)cf.onsubmit=function(e){
    e.preventDefault();
    var m="Hello ConFixed,\nName: "+document.getElementById("cn").value+"\nPhone: "+document.getElementById("cp").value+"\nMessage: "+document.getElementById("cm").value;
    window.open("https://wa.me/918001513568?text="+encodeURIComponent(m),"_blank");
  };
  var lf=document.getElementById("loginForm");
  if(lf)lf.onsubmit=function(e){
    e.preventDefault();
    var n=document.getElementById("loginNote");
    n.style.display="block";
    n.textContent="The dealer portal is being set up. Please request dealer access on WhatsApp or email support@confixed.com.";
  };

  var kf=document.getElementById("careerForm");
  if(kf)kf.onsubmit=function(e){
    e.preventDefault();
    var m="Hello ConFixed,\nI am interested in careers.\nName: "+document.getElementById("kn").value+"\nPhone: "+document.getElementById("kp").value+"\nArea: "+document.getElementById("kr").value+"\nAbout me: "+document.getElementById("km").value;
    window.open("https://wa.me/918001513568?text="+encodeURIComponent(m),"_blank");
  };
  var ef=document.getElementById("empForm");
  if(ef)ef.onsubmit=function(e){
    e.preventDefault();
    var n=document.getElementById("empNote");
    n.style.display="block";
    n.textContent="The employee portal is being set up. Please contact your manager or email support@confixed.com for access.";
  };
});
