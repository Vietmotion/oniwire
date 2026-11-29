window.createOniwireInsideEditor = function createOniwireInsideEditor(deps){
  const { state, pushHistory, render, renderInspector, evaluateAndRender, toast, outputParams,
    isSupported, canvasSize } = deps;
  return function openInsideEditor(){
    const original = state.nodes.get(String(state.selected));
    if(!original || original.type !== "Package"){ toast("Select a Package to view it."); return; }
    let childGraph;
    try{
      if(original.params?.graph?.nodes?.some(node => !isSupported(node.type))) throw new Error("Package contains unsupported nodes.");
      childGraph = window.oniwirePackageInside.create(original.params, state.nextId, state.nextGroupId, outputParams(), canvasSize());
    }catch(error){ toast(`Package: ${error.message}`); return; }

    const editor = document.querySelector(".editorWrap");
    if(!editor || document.querySelector(".packageInlineEditor")) return;
    const panel = document.createElement("div");
    panel.className = "packageInlineEditor";
    const toolbar = document.createElement("div");
    toolbar.className = "packageGraphToolbar";
    const main = document.createElement("button");
    main.type = "button";
    main.textContent = "Main";
    main.title = "Save Package edits and return to Main";
    const separator = document.createElement("span");
    separator.textContent = "›";
    const title = document.createElement("strong");
    title.textContent = original.name || "Package";
    const status = document.createElement("span");
    status.className = "packageGraphStatus";
    status.textContent = "Loading…";
    const discard = document.createElement("button");
    discard.type = "button";
    discard.textContent = "Discard edits";
    toolbar.append(main, separator, title, status, discard);
    panel.appendChild(toolbar);
    const frame = document.createElement("iframe");
    frame.title = "Package node editor";
    frame.className = "packageGraphFrame";
    const url = new URL(window.location.href);
    url.searchParams.set("oniwireInside", "1");
    url.hash = "";
    frame.src = url.href;
    panel.appendChild(frame);
    let bridge = null;
    let initialDraft = null;
    let syncLayout = null;
    let syncingLayout = false;
    frame.addEventListener("load", () => {
      try{
        const childDocument = frame.contentDocument;
        const parentApp = document.querySelector(".app");
        const childApp = childDocument.querySelector(".app");
        const childEditor = childDocument.querySelector(".editorWrap");
        if(!parentApp || !childApp || !childEditor) throw new Error("Package editor layout is unavailable.");
        childApp.className = parentApp.className;
        const rootStyle = getComputedStyle(document.documentElement);
        for(const variable of ["--leftW", "--rightW", "--rightWMin", "--topH", "--gap"]){
          childDocument.documentElement.style.setProperty(variable, rootStyle.getPropertyValue(variable));
        }
        childEditor.insertBefore(toolbar, childEditor.firstChild);
        const parentInspector = document.querySelector(".inspector");
        const childInspector = childDocument.querySelector(".inspector");
        const parentPreview = document.querySelector(".preview");
        const childPreview = childDocument.querySelector(".preview");
        const parentLeft = document.querySelector(".left");
        const childLeft = childDocument.querySelector(".left");
        if(!parentInspector || !childInspector || !parentPreview || !childPreview || !parentLeft || !childLeft){
          throw new Error("Package editor layout is unavailable.");
        }
        syncLayout = () => {
          for(const [source, target] of [[editor, childEditor], [parentInspector, childInspector],
            [parentPreview, childPreview], [parentLeft, childLeft]]){
            const rect = source.getBoundingClientRect();
            for(const [property, value] of Object.entries({
              position: "fixed", left: `${rect.left}px`, top: `${rect.top}px`,
              width: `${rect.width}px`, height: `${rect.height}px`, margin: "0"
            })) target.style.setProperty(property, value, "important");
          }
        };
        syncLayout();
        window.addEventListener("resize", syncLayout);
        const parentToggle = document.getElementById("btnClearSel");
        const childToggle = childDocument.getElementById("btnClearSel");
        if(parentToggle && childToggle) childToggle.addEventListener("click", () => {
          syncingLayout = true;
          try{ parentToggle.click(); syncLayout(); }
          finally{ syncingLayout = false; }
        });
        bridge = frame.contentWindow.oniwireInsideBridge;
        if(!bridge) throw new Error("Package editor failed to start.");
        bridge.load(childGraph, original.id, state.wires);
        initialDraft = window.oniwirePackageInside.extract(
          bridge.snapshot(), original.params, original.id, state.wires, bridge.ports
        );
        status.textContent = "";
      }catch(error){ status.textContent = error.message; }
    });
    const blockOutsideControls = event => {
      if(!syncingLayout && !panel.contains(event.target)){
        event.preventDefault();
        event.stopImmediatePropagation();
        status.textContent = "Return to Main to save or discard Package edits first.";
      }
    };
    const blockOutsideShortcuts = event => {
      if(!panel.contains(event.target)){
        event.preventDefault();
        event.stopImmediatePropagation();
        status.textContent = "Return to Main to save or discard Package edits first.";
      }
    };
    const warnBeforeUnload = event => { event.preventDefault(); event.returnValue = ""; };
    function close(){
      document.removeEventListener("click", blockOutsideControls, true);
      document.removeEventListener("pointerdown", blockOutsideControls, true);
      document.removeEventListener("mousedown", blockOutsideControls, true);
      window.removeEventListener("keydown", blockOutsideShortcuts, true);
      window.removeEventListener("beforeunload", warnBeforeUnload);
      if(syncLayout) window.removeEventListener("resize", syncLayout);
      document.body.classList.remove("packageEditing");
      panel.remove();
    }
    discard.onclick = () => {
      if(window.confirm("Discard changes made inside this Package?")) close();
    };
    main.onclick = () => {
      try{
        if(!bridge) throw new Error("Package editor is not ready.");
        if(state.nodes.get(String(original.id)) !== original) throw new Error("Package changed; reopen it.");
        const graph = bridge.snapshot();
        const draft = window.oniwirePackageInside.extract(graph, original.params, original.id, state.wires, bridge.ports);
        const outsideIds = new Set();
        const outsideGroups = new Set([...state.groups.keys()].map(String));
        function collectOutside(node){
          outsideIds.add(String(node.id));
          if(node.type === "Package" && node.params?.graph){
            for(const inner of node.params.graph.nodes || []) collectOutside(inner);
            for(const group of node.params.graph.groups || []) outsideGroups.add(String(group.id));
          }
        }
        for(const node of state.nodes.values()) if(String(node.id) !== String(original.id)) collectOutside(node);
        if(draft.graph.nodes.some(node => outsideIds.has(String(node.id)))) throw new Error("An Inside node ID already exists outside.");
        if((draft.graph.groups || []).some(group => outsideGroups.has(String(group.id)))) throw new Error("An Inside group ID already exists outside.");
        if(JSON.stringify(draft) !== JSON.stringify(initialDraft)){
          pushHistory();
          original.params = draft;
          state.nextId = Math.max(state.nextId, Number(graph.nextId) || 1);
          state.nextGroupId = Math.max(state.nextGroupId, Number(graph.nextGroupId) || 1);
        }
        close();
        render();
        renderInspector();
        evaluateAndRender();
      }catch(error){ status.textContent = error.message; toast(`Package: ${error.message}`); }
    };
    document.body.appendChild(panel);
    document.body.classList.add("packageEditing");
    document.addEventListener("click", blockOutsideControls, true);
    document.addEventListener("pointerdown", blockOutsideControls, true);
    document.addEventListener("mousedown", blockOutsideControls, true);
    window.addEventListener("keydown", blockOutsideShortcuts, true);
    window.addEventListener("beforeunload", warnBeforeUnload);
    main.focus();
  };
};
