window.createOniwireToast = function createOniwireToast({ toastEl, state, durationMs = 1500 }){
	return function toast(msg){
		toastEl.textContent = msg;
		toastEl.classList.add("show");
		clearTimeout(state.toastTimer);
		state.toastTimer = setTimeout(() => toastEl.classList.remove("show"), durationMs);
	};
};

window.bindOniwireGlobalErrorHandlers = function bindOniwireGlobalErrorHandlers({ toast }){
	window.addEventListener("error", (e) => {
		try{
			console.error("App error:", e.error || e.message || e);
			toast(`Error: ${e.message || "see console"}`);
		}catch{}
	});

	window.addEventListener("unhandledrejection", (e) => {
		try{
			console.error("Unhandled promise:", e.reason || e);
			toast(`Error: ${(e.reason && e.reason.message) || "see console"}`);
		}catch{}
	});
};

window.oniwireEscapeAttr = function oniwireEscapeAttr(s){
	return String(s).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
};

window.oniwireHasSafeProjectIds = function oniwireHasSafeProjectIds(graph){
	const validId = id => (typeof id === "string" || (typeof id === "number" && Number.isFinite(id))) &&
		/^[A-Za-z0-9_-]+$/.test(String(id));
	const pending = [graph];
	while(pending.length){
		const current = pending.pop();
		if(!current || !Array.isArray(current.nodes) ||
			(current.groups !== undefined && !Array.isArray(current.groups))) return false;
		if((current.groups || []).some(group => !group || !validId(group.id))) return false;
		for(const node of current.nodes){
			if(!node || !validId(node.id)) return false;
			if(node.type === "Package" && node.params?.graph !== undefined) pending.push(node.params.graph);
		}
	}
	return true;
};

window.oniwirePortKey = function oniwirePortKey(nodeId, kind, port){
	return `${nodeId}:${kind}:${port}`;
};

window.oniwireClamp = function oniwireClamp(v, a, b){
	return Math.max(a, Math.min(b, v));
};

window.oniwireParseRatioString = function oniwireParseRatioString(raw){
	const s = String(raw || "").trim().toLowerCase().replace(/\s+/g, "");
	const match = s.match(/^(\d+(?:\.\d+)?)(?:x|:)(\d+(?:\.\d+)?)$/);
	if(!match) return null;
	const w = Number(match[1]);
	const h = Number(match[2]);
	if(!w || !h) return null;
	return { w, h };
};

window.oniwireEditorMouse = function oniwireEditorMouse(e, editorEl){
	const er = editorEl.getBoundingClientRect();
	return { x: e.clientX - er.left, y: e.clientY - er.top };
};

window.oniwireEditorToWorld = function oniwireEditorToWorld(x, y, state){
	return { x: (x - state.panX) / state.zoom, y: (y - state.panY) / state.zoom };
};

window.oniwireTopHToPx = function oniwireTopHToPx(value, appHeight){
	const v = String(value || "").trim();
	if(v.endsWith("vh")) return appHeight * (parseFloat(v) / 100);
	if(v.endsWith("px")) return parseFloat(v);
	return parseFloat(v) || appHeight * 0.5;
};

window.oniwireIsTypingTarget = function oniwireIsTypingTarget(el){
	if(!el) return false;
	const tag = el.tagName;
	return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable;
};

window.oniwireUid = function oniwireUid(state){
	return String(state.nextId++);
};

window.oniwireGetSelectedNodeIds = function oniwireGetSelectedNodeIds(state){
	return state.selectedNodes.size > 0
		? Array.from(state.selectedNodes)
		: (state.selected ? [state.selected] : []);
};

window.oniwireFindFirstOutputNode = function oniwireFindFirstOutputNode(state){
	for(const node of state.nodes.values()){
		if(node.type === "Output") return node;
	}
	return null;
};

window.createOniwireUtilsApi = function createOniwireUtilsApi(deps){
	const {
		serializeGraph,
		loadGraph,
		toast,
		setActiveProjectName,
		getProjectGeneration
	} = deps;

	const INDEX_KEY = "visual-node-app:saves:index";
	const DB_NAME = "visual-node-app:saves";
	const DB_VERSION = 1;
	const DB_STORE = "projects";

	function getSaveIndex(){
		try { return JSON.parse(localStorage.getItem(INDEX_KEY) || "[]"); }
		catch { return []; }
	}

	function setSaveIndex(list){
		localStorage.setItem(INDEX_KEY, JSON.stringify(list));
	}

	function keyFor(name){
		return `visual-node-app:save:${name}`;
	}

	function openProjectDb(){
		if(!("indexedDB" in window)) return Promise.reject(new Error("IndexedDB unavailable"));
		return new Promise((resolve, reject) => {
			const req = indexedDB.open(DB_NAME, DB_VERSION);
			req.onupgradeneeded = () => {
				const db = req.result;
				if(!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
			};
			req.onsuccess = () => resolve(req.result);
			req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
			req.onblocked = () => reject(new Error("IndexedDB blocked"));
		});
	}

	async function putProjectBlob(name, raw){
		try{
			localStorage.setItem(keyFor(name), raw);
			return "localStorage";
		}catch(_err){
			const db = await openProjectDb();
			await new Promise((resolve, reject) => {
				const tx = db.transaction(DB_STORE, "readwrite");
				tx.objectStore(DB_STORE).put(raw, name);
				tx.oncomplete = () => resolve();
				tx.onerror = () => reject(tx.error || new Error("IndexedDB write failed"));
			});
			try{ localStorage.removeItem(keyFor(name)); }catch{}
			return "indexedDB";
		}
	}

	async function getProjectBlob(name){
		const localRaw = localStorage.getItem(keyFor(name));
		if(localRaw) return localRaw;
		const db = await openProjectDb();
		return await new Promise((resolve, reject) => {
			const tx = db.transaction(DB_STORE, "readonly");
			const req = tx.objectStore(DB_STORE).get(name);
			req.onsuccess = () => resolve(typeof req.result === "string" ? req.result : "");
			req.onerror = () => reject(req.error || new Error("IndexedDB read failed"));
		});
	}

	async function deleteProjectBlob(name){
		try{ localStorage.removeItem(keyFor(name)); }catch{}
		try{
			const db = await openProjectDb();
			await new Promise((resolve, reject) => {
				const tx = db.transaction(DB_STORE, "readwrite");
				tx.objectStore(DB_STORE).delete(name);
				tx.oncomplete = () => resolve();
				tx.onerror = () => reject(tx.error || new Error("IndexedDB delete failed"));
			});
		}catch(_err){
			// Ignore fallback cleanup failures.
		}
	}

	function refreshProjectList(selectedName = ""){
		const sel = document.getElementById("projectList");
		if(!sel) return;

		const list = getSaveIndex();
		sel.innerHTML = "";
		if(!list.length){
			const opt = document.createElement("option");
			opt.value = "";
			opt.textContent = "No saved projects";
			opt.disabled = true;
			opt.selected = true;
			sel.appendChild(opt);
			return;
		}
		for(const name of list){
			const opt = document.createElement("option");
			opt.value = name;
			opt.textContent = name;
			if(selectedName && name === selectedName) opt.selected = true;
			sel.appendChild(opt);
		}
	}

	async function saveNamed(name){
		name = (name || "").trim();
		if(!name){ toast("Name your project first."); return; }

		const payload = serializeGraph();
		const generation = getProjectGeneration?.();
		payload.name = name;
		payload.savedAt = new Date().toISOString();

		try{
			await putProjectBlob(name, JSON.stringify(payload));
		}catch(e){
			console.error(e);
			toast("Save failed (storage error).");
			return;
		}

		// Keep newest save at top and avoid duplicate entries.
		const list = getSaveIndex().filter(n => n !== name);
		list.unshift(name);
		setSaveIndex(list);
		refreshProjectList(name);
		const nameInput = document.getElementById("projectName");
		if(nameInput) nameInput.value = name;
		if(generation === getProjectGeneration?.()) setActiveProjectName?.(name);
		toast(`Saved: ${name} ✅`);
	}

	async function loadNamed(name){
		name = (name || "").trim();
		if(!name){ toast("Pick a project to load."); return; }

		let raw = "";
		try{
			raw = await getProjectBlob(name);
		}catch(e){
			console.error(e);
			toast("Load failed.");
			return;
		}
		if(!raw){ toast("Not found."); return; }

		try{
			loadGraph(JSON.parse(raw));
			refreshProjectList(name);
			const nameInput = document.getElementById("projectName");
			if(nameInput) nameInput.value = name;
			setActiveProjectName?.(name);
			toast(`Loaded: ${name} ✅`);
		}catch(e){
			console.error(e);
			toast(`Load failed: ${e.message}`);
		}
	}

	async function deleteNamed(name){
		name = (name || "").trim();
		if(!name){ toast("Pick a project to delete."); return; }

		await deleteProjectBlob(name);
		const list = getSaveIndex().filter(n => n !== name);
		setSaveIndex(list);
		refreshProjectList();
		toast(`Deleted: ${name}`);
	}

	function importProjectFromFile(){
		const inp = document.createElement("input");
		inp.type = "file";
		inp.accept = "application/json";

		inp.onchange = async () => {
			const file = inp.files?.[0];
			if(!file) return;

			try{
				const text = await file.text();
				const data = JSON.parse(text);

				// Accept both raw graph JSON and wrapped animation-data exports.
				const graphPayload = (() => {
					if(data && Array.isArray(data.nodes)) return data;
					if(data && data.project && Array.isArray(data.project.nodes)) return data.project;
					return null;
				})();

				if(!graphPayload){
					toast("Import failed (unsupported Oniwire JSON format).");
					return;
				}

				loadGraph(graphPayload);
				toast(`Imported: ${file.name} ✅`);
			}catch(e){
				console.error(e);
				toast(`Import failed: ${e.message}`);
			}
		};

		inp.click();
	}

	function bindProjectButtons(){
		document.getElementById("btnSaveNamed")?.addEventListener("click", (ev) => {
			ev.preventDefault();
			const name = document.getElementById("projectName")?.value;
			saveNamed(name);
		});

		document.getElementById("btnLoadNamed")?.addEventListener("click", (ev) => {
			ev.preventDefault();
			const sel = document.getElementById("projectList");
			const pick = sel?.value;
			loadNamed(pick);
		});

		document.getElementById("btnDeleteProject")?.addEventListener("click", (ev) => {
			ev.preventDefault();
			const sel = document.getElementById("projectList");
			const pick = sel?.value;
			deleteNamed(pick);
		});
	}

	function initProjectUtils(){
		refreshProjectList();
	}

	return {
		getSaveIndex,
		setSaveIndex,
		keyFor,
		refreshProjectList,
		getProjectBlob,
		saveNamed,
		loadNamed,
		deleteNamed,
		importProjectFromFile,
		bindProjectButtons,
		initProjectUtils
	};
};
