window.createOniwireNodeMenuApi = function createOniwireNodeMenuApi(deps){
  const {
    menuEl,
    triggerEl,
    NODE_DEFS,
    NODE_CATEGORIES,
    getNodeDisplayName,
    addNode,
    canAddNodeType,
    onBlockedNodeType
  } = deps;

  const NODE_LABELS = {
    GenerateImage: "Generate Image",
    GenerateVideo: "Generate Video",
    ColorCorrect: "Color Corrector",
    MotionIn: "Motion - In",
    Motion: "Motion - Act",
    MotionOut: "Motion - Out"
  };

  const HIDDEN_NODE_TYPES = new Set(["Kalei", "PackageInput", "PackageOutput"]);
  const EFFECT_NODE_TYPES = new Set(["Blur", "Erode", "Mirror", "Glow", "Curves", "Grade", "Hue", "Stylize", "ColorCorrect"]);
  const SECTION_ORDER = ["Generator", "Operation", "Motion", "Effect", "Editor", "Output", "Other"];
  let activeCategory = "Generator";

  function setOpen(open){
    if(!menuEl) return;
    menuEl.classList.toggle("hidden", !open);
    menuEl.setAttribute("aria-hidden", open ? "false" : "true");
    triggerEl?.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function close(){
    setOpen(false);
  }

  function getSection(type){
    const category = NODE_CATEGORIES[type] || "Other";
    if(category === "Generators") return "Generator";
    if(category === "Operations") return EFFECT_NODE_TYPES.has(type) ? "Effect" : "Operation";
    return category;
  }

  function getSections(){
    const groups = new Map();
    for(const type of Object.keys(NODE_DEFS || {})){
      if(HIDDEN_NODE_TYPES.has(type)) continue;
      const category = getSection(type);
      if(!groups.has(category)) groups.set(category, []);
      groups.get(category).push(type);
    }
    return Array.from(groups.entries()).sort(([a], [b]) => {
      const indexA = SECTION_ORDER.indexOf(a);
      const indexB = SECTION_ORDER.indexOf(b);
      return (indexA < 0 ? SECTION_ORDER.length : indexA) - (indexB < 0 ? SECTION_ORDER.length : indexB) || a.localeCompare(b);
    });
  }

  function renderMenu(){
    const sections = getSections();
    if(!sections.some(([category]) => category === activeCategory)){
      activeCategory = sections[0]?.[0] || "";
    }

    const categoriesEl = document.createElement("div");
    categoriesEl.className = "nodeMenuCategories";
    categoriesEl.setAttribute("role", "group");
    categoriesEl.setAttribute("aria-label", "Node sections");
    for(const [category] of sections){
      const button = document.createElement("button");
      button.type = "button";
      button.className = "nodeMenuCategory" + (category === activeCategory ? " active" : "");
      button.setAttribute("role", "menuitemradio");
      button.setAttribute("aria-checked", category === activeCategory ? "true" : "false");
      button.dataset.category = category;
      button.textContent = category;
      button.addEventListener("mouseenter", () => {
        if(activeCategory === category) return;
        activeCategory = category;
        renderMenu();
      });
      categoriesEl.appendChild(button);
    }

    const nodesEl = document.createElement("div");
    nodesEl.className = "nodeMenuNodes";
    nodesEl.setAttribute("role", "group");
    nodesEl.setAttribute("aria-label", `${activeCategory} nodes`);
    const activeTypes = sections.find(([category]) => category === activeCategory)?.[1] || [];
    activeTypes.sort((a, b) => getDisplayName(a).localeCompare(getDisplayName(b)));
    for(const type of activeTypes){
      const gate = typeof canAddNodeType === "function" ? canAddNodeType(type) : { ok: true };
      const item = document.createElement("button");
      item.type = "button";
      item.className = "nodeDropdownItem";
      item.setAttribute("role", "menuitem");
      item.dataset.node = type;
      item.textContent = getDisplayName(type);
      if(gate && gate.ok === false){
        item.disabled = true;
        item.title = gate.reason || "Blocked by current export mode";
      }
      nodesEl.appendChild(item);
    }

    menuEl.replaceChildren(categoriesEl, nodesEl);
  }

  function positionMenu(){
    menuEl.style.maxHeight = "";
    const buttonRect = triggerEl.getBoundingClientRect();
    const menuRect = menuEl.getBoundingClientRect();
    const viewportWidth = document.documentElement?.clientWidth || window.innerWidth;
    const viewportHeight = document.documentElement?.clientHeight || window.innerHeight;
    const width = Math.min(menuRect.width || 360, viewportWidth);
    const height = Math.min(menuRect.height || 360, viewportHeight);
    const belowSpace = Math.max(0, viewportHeight - buttonRect.bottom - 16);
    const aboveSpace = Math.max(0, buttonRect.top - 16);
    const placeBelow = belowSpace >= height || belowSpace >= aboveSpace;
    const availableHeight = placeBelow ? belowSpace : aboveSpace;
    const top = placeBelow
      ? Math.min(buttonRect.bottom + 8, viewportHeight - 8)
      : Math.max(8, buttonRect.top - Math.min(height, availableHeight) - 8);
    const left = Math.max(8, Math.min(buttonRect.right + 8, viewportWidth - width - 8));
    menuEl.style.maxHeight = `${Math.min(height, availableHeight)}px`;
    menuEl.style.left = `${left}px`;
    menuEl.style.top = `${top}px`;
  }

  function open(){
    if(!menuEl || !triggerEl) return;
    renderMenu();
    setOpen(true);
    positionMenu();
  }

  function bind(){
    triggerEl?.addEventListener("click", () => {
      if(menuEl && !menuEl.classList.contains("hidden")) close();
      else open();
    });

    menuEl?.addEventListener("click", (event) => {
      const categoryButton = event.target.closest?.(".nodeMenuCategory");
      if(categoryButton){
        const category = categoryButton.dataset.category;
        if(category){
          activeCategory = category;
          renderMenu();
        }
        return;
      }

      const item = event.target.closest?.(".nodeDropdownItem");
      const type = item?.dataset.node;
      if(!type || item.disabled) return;

      const gate = typeof canAddNodeType === "function" ? canAddNodeType(type) : { ok: true };
      if(gate && gate.ok === false){
        if(typeof onBlockedNodeType === "function") onBlockedNodeType(type, gate.reason || "Blocked by current export mode");
        close();
        return;
      }
      addNode(type);
      close();
    });

    window.addEventListener("resize", () => {
      if(menuEl && !menuEl.classList.contains("hidden")) positionMenu();
    });

    menuEl?.addEventListener("keydown", (event) => {
      if(event.key === "Escape"){
        close();
        triggerEl?.focus();
      }
    });

    window.addEventListener("mousedown", (event) => {
      if(!menuEl || menuEl.classList.contains("hidden")) return;
      if(!triggerEl?.contains(event.target) && !menuEl.contains(event.target)) close();
    });

    window.addEventListener("keydown", (event) => {
      if(event.key === "Escape" && menuEl && !menuEl.classList.contains("hidden")){
        close();
        triggerEl?.focus();
      }
    });
  }

  function getDisplayName(type){
    return NODE_LABELS[type] || (typeof getNodeDisplayName === "function" ? getNodeDisplayName(type) : type);
  }

  return {
    bind,
    close,
    open
  };
};
