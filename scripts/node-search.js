window.createOniwireNodeSearchApi = function createOniwireNodeSearchApi(deps){
  const {
    NODE_DEFS,
    NODE_CATEGORIES,
    nodeSearchEl,
    nodeSearchInput,
    nodeSearchList,
    clamp,
    editorToWorld,
    addNode,
    packSelection,
    canAddNodeType,
    onBlockedNodeType,
    toast,
    isTypingTarget,
    editorEl,
    state
  } = deps;

  let nodeSearchItems = [];
  let nodeSearchIndex = 0;
  let nodeSearchOpen = false;
  let packSelected = true;
  let nodeSpawnEditorPos = { x: 0, y: 0 };

  const NODE_LABELS = {
    GenerateImage: "Generate Image",
    GenerateVideo: "Generate Video",
    ColorCorrect: "Color Corrector",
    MotionIn: "Motion - In",
    Motion: "Motion - Act",
    MotionOut: "Motion - Out"
  };

  const HIDDEN_NODE_TYPES = new Set(["Kalei", "PackageInput", "PackageOutput"]);

  function getNodeDisplayName(type){
    return NODE_LABELS[type] || type;
  }

  function getAllNodesForSearch(){
    return Object.keys(NODE_DEFS).filter(type => !HIDDEN_NODE_TYPES.has(type)).map(type => {
      const def = NODE_DEFS[type];
      const displayName = getNodeDisplayName(type);
      return {
        type,
        displayName,
        icon: def.icon || "⬛",
        category: NODE_CATEGORIES[type] || "Other",
        haystack: `${type} ${displayName} ${(NODE_CATEGORIES[type] || "")}`.toLowerCase()
      };
    }).sort((a, b) => (a.category + a.type).localeCompare(b.category + b.type));
  }

  function open(atEditorX, atEditorY, options = {}){
    nodeSpawnEditorPos = { x: atEditorX, y: atEditorY };
    packSelected = options.packSelected !== false;

    const pad = 14;
    const boxW = 360;
    const boxH = 420;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const rect = editorEl.getBoundingClientRect();
    const left = clamp(rect.left + atEditorX + 16, pad, vw - boxW - pad);
    const top = clamp(rect.top + atEditorY + 16, pad, vh - boxH - pad);

    nodeSearchEl.classList.remove("hidden");
    nodeSearchEl.style.placeItems = "start";
    nodeSearchEl.style.paddingLeft = left + "px";
    nodeSearchEl.style.paddingTop = top + "px";
    nodeSearchEl.setAttribute("aria-hidden", "false");

    nodeSearchOpen = true;
    nodeSearchInput.value = "";
    nodeSearchIndex = 0;

    renderList();
    nodeSearchInput.focus();
    nodeSearchInput.select();
  }

  function close(){
    nodeSearchEl.classList.add("hidden");
    nodeSearchEl.setAttribute("aria-hidden", "true");
    nodeSearchOpen = false;
    nodeSearchInput.blur();
  }

  function isOpen(){
    return nodeSearchOpen;
  }

  function filterNodes(query){
    const q = (query || "").trim().toLowerCase();
    const all = getAllNodesForSearch();
    if(!q) return all;

    const scored = [];
    for(const n of all){
      const name = n.type.toLowerCase();
      const displayName = n.displayName.toLowerCase();
      let score = 0;
      if(name.startsWith(q)) score += 100;
      if(displayName.startsWith(q)) score += 100;
      if(n.haystack.includes(q)) score += 10;
      if((n.category || "").toLowerCase().includes(q)) score += 5;
      if(score > 0) scored.push({ n, score });
    }
    scored.sort((a, b) => b.score - a.score || a.n.type.localeCompare(b.n.type));
    return scored.map(s => s.n);
  }

  function renderList(){
    nodeSearchItems = filterNodes(nodeSearchInput.value);
    if(nodeSearchIndex >= nodeSearchItems.length) nodeSearchIndex = Math.max(0, nodeSearchItems.length - 1);

    nodeSearchList.innerHTML = "";

    if(nodeSearchItems.length === 0){
      const empty = document.createElement("div");
      empty.className = "nodeItem";
      empty.style.opacity = "0.6";
      empty.style.cursor = "default";
      empty.innerHTML = `<div class="nodeLeft"><div class="nodeIcon">🙃</div><div class="nodeText"><div class="nodeName">No results</div><div class="nodeCat">Try another keyword</div></div></div><div class="nodeHint">Esc</div>`;
      nodeSearchList.appendChild(empty);
      return;
    }

    nodeSearchItems.forEach((item, idx) => {
      const row = document.createElement("div");
      row.className = "nodeItem" + (idx === nodeSearchIndex ? " active" : "");
      row.innerHTML = `
        <div class="nodeLeft">
          <div class="nodeIcon">${item.icon}</div>
          <div class="nodeText">
            <div class="nodeName">${item.displayName}</div>
            <div class="nodeCat">${item.category}</div>
          </div>
        </div>
        <div class="nodeHint">Enter</div>
      `;
      row.addEventListener("mouseenter", () => {
        nodeSearchIndex = idx;
        syncActiveRow();
      });
      row.addEventListener("mousedown", (e) => {
        e.preventDefault();
      });
      row.addEventListener("click", () => {
        addNodeFromSearch(item.type);
      });
      nodeSearchList.appendChild(row);
    });

    scrollActiveIntoView();
  }

  function syncActiveRow(){
    const rows = nodeSearchList.querySelectorAll(".nodeItem");
    rows.forEach((r, i) => r.classList.toggle("active", i === nodeSearchIndex));
    scrollActiveIntoView();
  }

  function scrollActiveIntoView(){
    const rows = nodeSearchList.querySelectorAll(".nodeItem");
    const active = rows[nodeSearchIndex];
    if(active) active.scrollIntoView({ block: "nearest" });
  }

  function addNodeFromSearch(type){
    const gate = typeof canAddNodeType === "function" ? canAddNodeType(type) : { ok: true };
    if(gate && gate.ok === false){
      if(typeof onBlockedNodeType === "function") onBlockedNodeType(type, gate.reason || "Node blocked by export mode");
      else toast(gate.reason || "Node blocked by export mode");
      close();
      return;
    }

    const world = editorToWorld(nodeSpawnEditorPos.x, nodeSpawnEditorPos.y);
    if(packSelected && type === "Package" && (state.selectedNodes.size || state.selected) && typeof packSelection === "function"){
      packSelection({ x: world.x, y: world.y });
      close();
      return;
    }
    const created = addNode(type, { x: world.x, y: world.y });
    close();
    if(created){
      toast(`Added: ${getNodeDisplayName(type)}`);
    }else{
      toast(`Cannot add ${getNodeDisplayName(type)} in current export mode.`);
    }
  }

  function bind(){
    nodeSearchInput.addEventListener("input", () => {
      nodeSearchIndex = 0;
      renderList();
    });

    nodeSearchEl.addEventListener("mousedown", (e) => {
      if(e.target === nodeSearchEl) close();
    });

    window.addEventListener("keydown", (e) => {
      if(!nodeSearchOpen) return;

      if(e.key === "Escape"){
        e.preventDefault();
        close();
        return;
      }

      if(e.key === "ArrowDown"){
        e.preventDefault();
        nodeSearchIndex = clamp(nodeSearchIndex + 1, 0, nodeSearchItems.length - 1);
        syncActiveRow();
        return;
      }

      if(e.key === "ArrowUp"){
        e.preventDefault();
        nodeSearchIndex = clamp(nodeSearchIndex - 1, 0, nodeSearchItems.length - 1);
        syncActiveRow();
        return;
      }

      if(e.key === "Enter"){
        e.preventDefault();
        const item = nodeSearchItems[nodeSearchIndex];
        if(item) addNodeFromSearch(item.type);
        return;
      }
    }, true);

    window.addEventListener("keydown", (e) => {
      if(e.code !== "Tab") return;
      if(isTypingTarget(e.target)) return;

      e.preventDefault();

      const rect = editorEl.getBoundingClientRect();
      const mouse = state.mouse;
      const insideEditor = mouse && mouse.x >= 0 && mouse.x <= rect.width &&
        mouse.y >= 0 && mouse.y <= rect.height;
      const mx = insideEditor ? mouse.x : rect.width * 0.5;
      const my = insideEditor ? mouse.y : rect.height * 0.5;

      open(mx, my);
    });
  }

  return {
    bind,
    open,
    close,
    isOpen
  };
};
