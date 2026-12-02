
const canvas = document.getElementById("writingCanvas");
const ctx = canvas.getContext("2d");

const saveStatus = document.getElementById("saveStatus");

const undoBtn = document.getElementById("undoBtn");
const redoBtn = document.getElementById("redoBtn");
const eraserBtn = document.getElementById("eraserBtn");
const copyPageBtn = document.getElementById("copyPageBtn");
const pasteImageBtn = document.getElementById("pasteImageBtn");

const previousPageBtn =
    document.getElementById("previousPageBtn");

const nextPageBtn =
    document.getElementById("nextPageBtn");

const addPageBtn =
    document.getElementById("addPageBtn");

const pageInfo =
    document.getElementById("pageInfo");

const DB_NAME = "HandwritingNotebook";
const STORE_NAME = "pages";

const PAGE_WIDTH = 1000;
const MIN_PAGE_HEIGHT = 1414;
const PAGE_GROW_STEP = 600;
const PAGE_WRITE_TRIGGER_MARGIN = 220;
const PASTE_MARGIN_X = 40;
const PASTE_TOP_MARGIN = 40;
const PASTE_GAP = 32;
const PASTE_BOTTOM_PADDING = 280;
const PASTE_TEXT_FONT_SIZE = 24;
const PASTE_TEXT_LINE_HEIGHT = 36;
const MAX_CANVAS_DIMENSION = 16384;
const MAX_CANVAS_AREA = 16777216;

let db;

let pages = [];
const imageCache = new Map();
let currentIndex = 0;
let pageHeight = MIN_PAGE_HEIGHT;

let strokes = [];
let redoStack = [];
let undoStack = [];

let activeStroke = null;
let eraserGestureActive = false;
let erasedInGesture = [];

let selectedColor = "#171717";
let currentTool = "pen";
let pencilWidth = 3;

let saveTimer = null;

const themeMeta = document.querySelector('meta[name="color-scheme"]');
const themeBtn = document.getElementById("themeBtn");
const fullscreenBtn = document.getElementById("fullscreenBtn");
const app = document.querySelector(".app");
const pencilWidthInput = document.getElementById("pencilWidth");
const pencilWidthValue = document.getElementById("pencilWidthValue");

let activePointerId = null;
let activeGestureTool = null;
let renderedPointCount = 0;
let strokeRenderFrame = null;
let lastPenActivityAt = Number.NEGATIVE_INFINITY;
let blockedTouchControl = null;
let blockedTouchTimer = null;

const PEN_TOUCH_GUARD_MS = 1600;
const CONTROL_SELECTOR =
    ".toolbar button, .toolbar input, .header-actions button, .footer button";

function getInteractiveControl(target) {
    return target instanceof Element
        ? target.closest(CONTROL_SELECTOR)
        : null;
}

function trackPenActivity(event) {
    if (event.pointerType === "pen") {
        lastPenActivityAt = performance.now();
    }
}

[
    "pointerover",
    "pointerdown",
    "pointermove",
    "pointerup",
    "pointercancel"
].forEach(eventName => {
    document.addEventListener(eventName, trackPenActivity, true);
});

document.addEventListener("pointerdown", event => {

    const control = getInteractiveControl(event.target);
    const isEraserTouch = control === eraserBtn;

    if (event.pointerType !== "touch" ||
        !control ||
        (!isEraserTouch &&
         performance.now() - lastPenActivityAt >= PEN_TOUCH_GUARD_MS)) {
        return;
    }

    blockedTouchControl = control;
    clearTimeout(blockedTouchTimer);
    blockedTouchTimer = setTimeout(() => {
        blockedTouchControl = null;
        blockedTouchTimer = null;
    }, PEN_TOUCH_GUARD_MS);

    event.preventDefault();
    event.stopImmediatePropagation();

}, true);

document.addEventListener("click", event => {

    const control = getInteractiveControl(event.target);
    const isRecentTouchClick =
        event.pointerType === "touch" &&
        (control === eraserBtn ||
         performance.now() - lastPenActivityAt < PEN_TOUCH_GUARD_MS);
    const isFallbackTouchClick =
        !event.pointerType &&
        event.detail > 0 &&
        control === blockedTouchControl;

    if (!control || (!isRecentTouchClick && !isFallbackTouchClick)) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    clearTimeout(blockedTouchTimer);
    blockedTouchControl = null;
    blockedTouchTimer = null;

}, true);


// =====================================
// THEME
// =====================================

function getInitialTheme() {

    try {

        const savedTheme = localStorage.getItem("handwriting-theme");

        if (savedTheme === "light" || savedTheme === "dark") {
            return savedTheme;
        }

    } catch (error) {
        console.warn("Unable to read theme preference.", error);
    }

    return "dark";

}

function applyTheme(theme, persist = true) {

    const isDark = theme === "dark";

    document.documentElement.dataset.theme = theme;
    themeMeta.content = theme;
    themeBtn.setAttribute("aria-pressed", String(isDark));
    themeBtn.setAttribute(
        "aria-label",
        isDark ? "Switch to light theme" : "Switch to dark theme"
    );
    themeBtn.title =
        isDark ? "Switch to light theme" : "Switch to dark theme";

    if (isDark && selectedColor === "#171717") {
        setSelectedColor("#F8FAFC");
    } else if (!isDark && selectedColor === "#F8FAFC") {
        setSelectedColor("#171717");
    }

    if (persist) {

        try {
            localStorage.setItem("handwriting-theme", theme);
        } catch (error) {
            console.warn("Unable to save theme preference.", error);
        }

    }

    if (canvas.width > 0 && canvas.height > 0) {
        redrawCanvas();
    }

}

themeBtn.addEventListener("click", () => {

    const nextTheme =
        document.documentElement.dataset.theme === "dark"
            ? "light"
            : "dark";

    applyTheme(nextTheme);

});

applyTheme(getInitialTheme(), false);

function updateFullscreenButton() {

    const isFullscreen = document.fullscreenElement === app;
    const label = isFullscreen ? "Exit full screen" : "Enter full screen";

    fullscreenBtn.setAttribute("aria-label", label);
    fullscreenBtn.setAttribute("aria-pressed", String(isFullscreen));
    fullscreenBtn.title = label;

}

fullscreenBtn.addEventListener("click", async () => {

    try {
        if (document.fullscreenElement === app) {
            await document.exitFullscreen();
        } else if (typeof app.requestFullscreen === "function") {
            await app.requestFullscreen();
        } else {
            throw new Error("Full-screen mode is not supported.");
        }
    } catch (error) {
        console.error("Unable to toggle full-screen mode.", error);
        saveStatus.textContent = "Full screen unavailable";
    }

});

document.addEventListener("fullscreenchange", () => {
    updateFullscreenButton();
    requestAnimationFrame(resizeCanvas);
});

function setSelectedColor(color) {

    selectedColor = color;

    currentTool = "pen";

    document.querySelectorAll(".color-btn").forEach(button => {
        button.classList.toggle(
            "selected",
            button.dataset.color === color
        );
    });

    eraserBtn.classList.remove("active");
    eraserBtn.setAttribute("aria-pressed", "false");

}

try {
    const savedWidth = Number(
        localStorage.getItem("handwriting-pencil-width")
    );

    if (savedWidth >= 1 && savedWidth <= 12) {
        pencilWidth = savedWidth;
    }
} catch (error) {
    console.warn("Unable to read pencil width.", error);
}

pencilWidthInput.value = String(pencilWidth);
pencilWidthValue.textContent = `${pencilWidth} px`;
pencilWidthInput.setAttribute(
    "aria-valuetext",
    `${pencilWidth} pixels`
);

pencilWidthInput.addEventListener("input", () => {

    pencilWidth = Number(pencilWidthInput.value);

    pencilWidthValue.textContent = `${pencilWidth} px`;
    pencilWidthInput.setAttribute(
        "aria-valuetext",
        `${pencilWidth} pixels`
    );

    try {
        localStorage.setItem(
            "handwriting-pencil-width",
            String(pencilWidth)
        );
    } catch (error) {
        console.warn("Unable to save pencil width.", error);
    }

});


// =====================================
// 1. OPEN INDEXEDDB
// =====================================

function openDatabase() {

    return new Promise((resolve, reject) => {

        const request = indexedDB.open(DB_NAME, 1);

        request.onupgradeneeded = (event) => {

            const database = event.target.result;

            if (!database.objectStoreNames.contains(STORE_NAME)) {

                database.createObjectStore(STORE_NAME, {
                    keyPath: "id"
                });

            }

        };

        request.onsuccess = () => {
            resolve(request.result);
        };

        request.onerror = () => {
            reject(request.error);
        };

    });

}


// =====================================
// 2. SAVE PAGE TO INDEXEDDB
// =====================================

function savePageToDB(page) {

    return new Promise((resolve, reject) => {

        const transaction = db.transaction(
            STORE_NAME,
            "readwrite"
        );

        const store = transaction.objectStore(STORE_NAME);

        store.put(page);

        transaction.oncomplete = () => resolve();

        transaction.onerror = () => reject(transaction.error);

        transaction.onabort = () => reject(transaction.error);

    });

}


// =====================================
// 3. LOAD ALL PAGES
// =====================================

function loadAllPages() {

    return new Promise((resolve, reject) => {

        const transaction = db.transaction(
            STORE_NAME,
            "readonly"
        );

        const store = transaction.objectStore(STORE_NAME);

        const request = store.getAll();

        request.onsuccess = () => resolve(request.result);

        request.onerror = () => reject(request.error);

    });

}


// =====================================
// 4. CREATE A NEW PAGE
// =====================================

function createPage() {

    const nextNumber = pages.length
        ? Math.max(...pages.map(page => page.pageNumber)) + 1
        : 1;

    return {
        id: crypto.randomUUID(),
        pageNumber: nextNumber,
        height: MIN_PAGE_HEIGHT,
        strokes: [],
        updatedAt: new Date().toISOString()
    };

}


// =====================================
// 5. INITIALIZE APPLICATION
// =====================================

async function initialize() {

    try {

        saveStatus.textContent = "Loading...";

        db = await openDatabase();

        pages = await loadAllPages();

        pages.sort((a, b) => a.pageNumber - b.pageNumber);

        if (pages.length === 0) {

            const firstPage = createPage();

            await savePageToDB(firstPage);

            pages.push(firstPage);

        }

        currentIndex = 0;

        openCurrentPage();

        saveStatus.textContent = "Saved locally";

    } catch (error) {

        console.error(error);

        saveStatus.textContent = "Storage error";

        alert("Unable to initialize local storage.");

    }

}


// =====================================
// 6. OPEN CURRENT PAGE
// =====================================

function getStrokeBottomY(stroke) {

    if (!stroke) return 0;

    if (stroke.kind === "image" || stroke.kind === "text") {
        return (stroke.y || 0) + (stroke.height || 0);
    }

    if (!stroke.points || stroke.points.length === 0) return 0;

    let maxY = 0;

    for (let i = 0; i < stroke.points.length; i++) {
        if (stroke.points[i].y > maxY) {
            maxY = stroke.points[i].y;
        }
    }

    return maxY;

}

function getContentBottomY(strokeList = strokes) {

    let maxY = 0;

    for (let i = 0; i < strokeList.length; i++) {
        const bottom = getStrokeBottomY(strokeList[i]);
        if (bottom > maxY) {
            maxY = bottom;
        }
    }

    return maxY;

}

function getRequiredPageHeight(strokeList, savedHeight) {

    const contentBottom = getContentBottomY(strokeList);
    const baseHeight = Number.isFinite(savedHeight)
        ? savedHeight
        : MIN_PAGE_HEIGHT;
    const minForContent = contentBottom > 0
        ? Math.ceil(contentBottom + PASTE_BOTTOM_PADDING)
        : MIN_PAGE_HEIGHT;

    return Math.max(MIN_PAGE_HEIGHT, Math.ceil(baseHeight), minForContent);

}

function syncCanvasAspectRatio() {

    canvas.style.aspectRatio = `${PAGE_WIDTH} / ${pageHeight}`;

}

function ensurePageHeight(minRequiredHeight) {

    const targetHeight = Math.max(MIN_PAGE_HEIGHT, Math.ceil(minRequiredHeight));

    if (targetHeight <= pageHeight) return false;

    pageHeight = targetHeight;

    if (pages[currentIndex]) {
        pages[currentIndex].height = pageHeight;
    }

    syncCanvasAspectRatio();
    resizeCanvas();

    return true;

}

function scrollCanvasYIntoView(canvasY) {

    const rect = canvas.getBoundingClientRect();

    if (!rect.height || !pageHeight) return;

    const targetScreenY = rect.top + (canvasY / pageHeight) * rect.height;

    if (document.fullscreenElement === app) {
        const container = canvas.parentElement;

        if (container) {
            const containerRect = container.getBoundingClientRect();
            const relativeBottom = targetScreenY - containerRect.top + container.scrollTop;
            const targetScrollTop = Math.max(0, relativeBottom - container.clientHeight + 48);

            if (targetScrollTop > container.scrollTop) {
                container.scrollTo({
                    top: targetScrollTop,
                    behavior: "smooth"
                });
            }
        }

        return;
    }

    if (targetScreenY > window.innerHeight - 40) {
        const targetScrollY = Math.max(
            0,
            window.scrollY + targetScreenY - window.innerHeight + 80
        );

        window.scrollTo({
            top: targetScrollY,
            behavior: "smooth"
        });
    }

}

function openCurrentPage() {

    const page = pages[currentIndex];

    strokes = page.strokes || [];

    pageHeight = getRequiredPageHeight(strokes, page.height);
    page.height = pageHeight;

    redoStack = [];
    undoStack = [];

    activeStroke = null;

    syncCanvasAspectRatio();

    updatePageInfo();

    updateButtons();

    resizeCanvas();

}


// =====================================
// 7. UPDATE PAGE INFORMATION
// =====================================

function updatePageInfo() {

    pageInfo.textContent =
        `Page ${currentIndex + 1} of ${pages.length}`;

    previousPageBtn.disabled = currentIndex === 0;

    nextPageBtn.disabled = currentIndex === pages.length - 1;

}


// =====================================
// 8. RESIZE CANVAS
// =====================================

function resizeCanvas() {

    const rect = canvas.getBoundingClientRect();

    if (!rect.width || !rect.height) return;

    const baseDpr = Math.min(window.devicePixelRatio || 1, 3);
    const maxDprByDim = Math.min(
        MAX_CANVAS_DIMENSION / rect.width,
        MAX_CANVAS_DIMENSION / rect.height
    );
    const maxDprByArea = Math.sqrt(
        MAX_CANVAS_AREA / (rect.width * rect.height)
    );
    const dpr = Math.max(
        0.5,
        Math.min(baseDpr, maxDprByDim, maxDprByArea)
    );

    canvas.width = Math.max(1, Math.round(rect.width * dpr));

    canvas.height = Math.max(1, Math.round(rect.height * dpr));

    ctx.setTransform(
        canvas.width / PAGE_WIDTH,
        0,
        0,
        canvas.height / pageHeight,
        0,
        0
    );

    redrawCanvas();

}


// =====================================
// 9. DRAW ONE STROKE
// =====================================

function getCachedImage(blob) {

    let image = imageCache.get(blob);

    if (image) return image;

    image = new Image();
    image.addEventListener("load", redrawCanvas, { once: true });
    const objectUrl = URL.createObjectURL(blob);

    image.addEventListener("load", () => {
        URL.revokeObjectURL(objectUrl);
    }, { once: true });
    image.addEventListener("error", event => {
        URL.revokeObjectURL(objectUrl);
        const error = new Error("Unable to load an image in this note.");
        console.error(error, event);
        saveStatus.textContent = "Image load error";
    }, { once: true });
    imageCache.set(blob, image);
    image.src = objectUrl;

    return image;

}

function drawTextBlock(stroke) {

    const lines = Array.isArray(stroke.lines)
        ? stroke.lines
        : String(stroke.text || "").split("\n");
    const fontSize = stroke.fontSize || PASTE_TEXT_FONT_SIZE;
    const lineHeight = stroke.lineHeight || PASTE_TEXT_LINE_HEIGHT;
    const textColor = stroke.color ||
        getComputedStyle(document.documentElement)
            .getPropertyValue("--text")
            .trim() ||
        "#171717";

    ctx.save();
    ctx.fillStyle = textColor;
    ctx.font = `400 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
    ctx.textBaseline = "top";

    lines.forEach((line, index) => {
        if (line) {
            ctx.fillText(line, stroke.x, stroke.y + index * lineHeight);
        }
    });

    ctx.restore();

}

function drawStroke(stroke) {

    if (stroke.kind === "image") {
        const image = getCachedImage(stroke.blob);

        if (image.complete && image.naturalWidth > 0) {
            ctx.drawImage(
                image,
                stroke.x,
                stroke.y,
                stroke.width,
                stroke.height
            );
        }

        return;
    }

    if (stroke.kind === "text") {
        drawTextBlock(stroke);
        return;
    }

    drawStrokeSegments(stroke, 0);

}

function drawStrokeSegments(stroke, firstPointIndex) {

    const points = stroke.points;

    if (!points || points.length === 0) return;

    ctx.save();

    ctx.globalCompositeOperation =
        stroke.tool === "erase"
            ? "destination-out"
            : "source-over";

    ctx.strokeStyle = stroke.color;

    ctx.fillStyle = stroke.color;

    ctx.lineCap = "round";

    ctx.lineJoin = "round";

    const getWidth = (pressure) => {

        if (stroke.tool === "erase") {
            return 24;
        }

        const width = stroke.width || pencilWidth;

        return width * (0.65 + pressure * 0.7);

    };

    if (points.length === 1 && firstPointIndex === 0) {

        const point = points[0];

        ctx.beginPath();

        ctx.arc(
            point.x,
            point.y,
            getWidth(point.p) / 2,
            0,
            Math.PI * 2
        );

        ctx.fill();

    }

    for (let i = Math.max(1, firstPointIndex);
         i < points.length;
         i++) {

        const previous = points[i - 1];
        const current = points[i];

        ctx.beginPath();

        ctx.lineWidth = getWidth(
            (previous.p + current.p) / 2
        );

        ctx.moveTo(previous.x, previous.y);

        ctx.lineTo(current.x, current.y);

        ctx.stroke();

    }

    ctx.restore();

}

function scheduleStrokeRender() {

    if (strokeRenderFrame !== null) return;

    strokeRenderFrame = requestAnimationFrame(() => {

        strokeRenderFrame = null;

        if (!activeStroke ||
            renderedPointCount >= activeStroke.points.length) return;

        drawStrokeSegments(activeStroke, renderedPointCount);

        renderedPointCount = activeStroke.points.length;

    });

}

function flushStrokeRender() {

    if (strokeRenderFrame !== null) {
        cancelAnimationFrame(strokeRenderFrame);
        strokeRenderFrame = null;
    }

    if (activeStroke &&
        renderedPointCount < activeStroke.points.length) {
        drawStrokeSegments(activeStroke, renderedPointCount);
        renderedPointCount = activeStroke.points.length;
    }

}


// =====================================
// 10. REDRAW ENTIRE CANVAS
// =====================================

function redrawCanvas() {

    if (strokeRenderFrame !== null) {
        cancelAnimationFrame(strokeRenderFrame);
        strokeRenderFrame = null;
    }

    ctx.clearRect(
        0,
        0,
        PAGE_WIDTH,
        pageHeight
    );

    strokes.forEach(drawStroke);

    if (activeStroke) {

        drawStroke(activeStroke);
        renderedPointCount = activeStroke.points.length;
    } else {
        renderedPointCount = 0;

    }

}


// =====================================
// 11. GET POINTER COORDINATES
// =====================================

function getPoint(event, rect = canvas.getBoundingClientRect()) {

    return {

        x: (event.clientX - rect.left)
            * PAGE_WIDTH / rect.width,

        y: (event.clientY - rect.top)
            * pageHeight / rect.height,

        p: event.pointerType === "pen"
            ? (event.pressure > 0 ? event.pressure : 0.5)
            : 0.5

    };

}

function appendPointerSamples(event) {

    if (!activeStroke) return;

    const coalescedEvents = event.getCoalescedEvents
        ? event.getCoalescedEvents()
        : [];
    const samples = coalescedEvents.length
        ? [...coalescedEvents, event]
        : [event];
    const rect = canvas.getBoundingClientRect();
    const initialPointCount = activeStroke.points.length;

    samples.forEach(sample => {

        const point = getPoint(sample, rect);
        const previous = activeStroke.points[
            activeStroke.points.length - 1
        ];

        if (point.x === previous.x &&
            point.y === previous.y &&
            point.p === previous.p) return;

        activeStroke.points.push(point);

    });

    if (activeStroke.points.length > initialPointCount) {
        scheduleStrokeRender();
    }

}


// =====================================
// STROKE-WISE ERASING
// =====================================

function distanceToSegment(point, start, end) {

    const dx = end.x - start.x;
    const dy = end.y - start.y;

    if (dx === 0 && dy === 0) {
        return Math.hypot(point.x - start.x, point.y - start.y);
    }

    const lengthSquared = dx * dx + dy * dy;

    let t =
        ((point.x - start.x) * dx +
         (point.y - start.y) * dy) /
        lengthSquared;

    t = Math.max(0, Math.min(1, t));

    const nearestX = start.x + t * dx;
    const nearestY = start.y + t * dy;

    return Math.hypot(point.x - nearestX, point.y - nearestY);

}

function strokeContainsPoint(stroke, point) {

    if (stroke.kind === "image" || stroke.kind === "text") {
        return false;
    }

    if (stroke.tool === "erase" ||
        !stroke.points ||
        stroke.points.length === 0) return false;

    if (stroke.points.length === 1) {
        return distanceToSegment(
            point,
            stroke.points[0],
            stroke.points[0]
        ) <= 24;
    }

    for (let i = 1; i < stroke.points.length; i++) {

        if (distanceToSegment(
            point,
            stroke.points[i - 1],
            stroke.points[i]
        ) <= 24) {
            return true;
        }

    }

    return false;

}

function eraseStrokesAtPoint(point) {

    const removed = [];

    strokes.forEach((stroke, index) => {

        if (strokeContainsPoint(stroke, point)) {

            removed.push({
                stroke,
                index
            });

        }

    });

    removed.forEach(entry => {

        const alreadyRemoved = erasedInGesture.some(
            erased => erased.stroke === entry.stroke
        );

        if (!alreadyRemoved) {
            erasedInGesture.push(entry);
        }

    });

    if (removed.length === 0) return;

    const removedStrokes = new Set(
        removed.map(entry => entry.stroke)
    );

    strokes = strokes.filter(
        stroke => !removedStrokes.has(stroke)
    );

}


// =====================================
// 12. START WRITING
// =====================================

// Prevent stylus touch scrolling on iPadOS while keeping finger pan-y scrolling
function preventStylusScroll(event) {

    const hasStylusTouch = Array.from(event.touches || []).some(
        touch => touch.touchType === "stylus"
    );

    if (hasStylusTouch || activePointerId !== null) {
        event.preventDefault();
    }

}

canvas.addEventListener("touchstart", preventStylusScroll, { passive: false });
canvas.addEventListener("touchmove", preventStylusScroll, { passive: false });

canvas.addEventListener("pointerdown", (event) => {

    // Ignore finger input.
    // Allow stylus and mouse.

    if (activePointerId !== null) return;

    if (event.pointerType === "touch") return;

    if (event.pointerType !== "pen" &&
        event.pointerType !== "mouse") return;

    event.preventDefault();

    activePointerId = event.pointerId;
    activeGestureTool = currentTool;

    try {
        canvas.setPointerCapture(event.pointerId);
    } catch (error) {
        activePointerId = null;
        activeGestureTool = null;
        console.error("Unable to capture the writing pointer.", error);
        return;
    }

    if (activeGestureTool === "erase") {

        eraserGestureActive = true;

        erasedInGesture = [];

        eraseStrokesAtPoint(getPoint(event));

        redrawCanvas();

    } else {

        activeStroke = {

            tool: "pen",

            color: selectedColor,

            width: pencilWidth,

            points: [getPoint(event)]

        };

        renderedPointCount = 0;
        drawStroke(activeStroke);
        renderedPointCount = activeStroke.points.length;

    }

});


// =====================================
// 13. CONTINUE WRITING
// =====================================

function continueWriting(event) {

    if (activePointerId !== event.pointerId) return;

    event.preventDefault();

    if (activeGestureTool === "erase") {

        if (!eraserGestureActive) return;

        eraseStrokesAtPoint(getPoint(event));

        redrawCanvas();

        return;

    }

    if (!activeStroke) return;

    appendPointerSamples(event);

}

canvas.addEventListener("pointermove", continueWriting);

if ("onpointerrawupdate" in canvas) {
    canvas.addEventListener("pointerrawupdate", event => {
        if (event.pointerType === "pen" &&
            activeGestureTool === "pen") {
            continueWriting(event);
        }
    });
}


// =====================================
// 14. FINISH WRITING
// =====================================

function finishStroke(event, canceled = false) {

    if (activePointerId !== event.pointerId) return;

    if (activeGestureTool === "erase") {

        if (!eraserGestureActive) return;

        if (erasedInGesture.length > 0) {

            undoStack.push({
                type: "erase",
                entries: erasedInGesture
            });

            redoStack = [];

            scheduleSave();

        }

        eraserGestureActive = false;

        erasedInGesture = [];

        activePointerId = null;
        activeGestureTool = null;

        redrawCanvas();

        updateButtons();

        return;

    }

    if (!activeStroke) return;

    if (!canceled) {
        const point = getPoint(event);
        const previous =
            activeStroke.points[activeStroke.points.length - 1];

        if (point.x !== previous.x ||
            point.y !== previous.y ||
            point.p !== previous.p) {
            activeStroke.points.push(point);
        }
    }

    flushStrokeRender();

    const finishedStroke = activeStroke;

    strokes.push(finishedStroke);

    undoStack.push({
        type: "add",
        entries: [{
            stroke: finishedStroke,
            index: strokes.length - 1
        }]
    });

    activeStroke = null;
    renderedPointCount = 0;

    activePointerId = null;
    activeGestureTool = null;

    redoStack = [];

    const strokeBottom = getStrokeBottomY(finishedStroke);

    if (strokeBottom > pageHeight - PAGE_WRITE_TRIGGER_MARGIN) {
        ensurePageHeight(
            Math.max(
                pageHeight + PAGE_GROW_STEP,
                strokeBottom + PASTE_BOTTOM_PADDING
            )
        );
    }

    updateButtons();

    scheduleSave();

}

canvas.addEventListener("pointerup", event => finishStroke(event));

canvas.addEventListener("pointercancel", event => finishStroke(event, true));

canvas.addEventListener("lostpointercapture", event => {
    finishStroke(event, true);
});


// =====================================
// 15. PEN COLOUR SELECTION
// =====================================

document.querySelectorAll(".color-btn").forEach(button => {

    button.addEventListener("click", () => {

        setSelectedColor(button.dataset.color);

    });

});


// =====================================
// 16. ERASER
// =====================================

eraserBtn.addEventListener("click", () => {

    currentTool = "erase";

    document.querySelectorAll(".color-btn")
        .forEach(btn => btn.classList.remove("selected"));

    eraserBtn.classList.add("active");
    eraserBtn.setAttribute("aria-pressed", "true");

});

document.addEventListener("keydown", event => {

    if (event.code !== "KeyE" ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        event.target?.isContentEditable) return;

    if (currentTool === "erase") {
        setSelectedColor(selectedColor);
    } else {
        eraserBtn.click();
    }

});


// =====================================
// 17. CLIPBOARD
// =====================================

const SUPPORTED_IMAGE_TYPES = new Set([
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
    "image/bmp"
]);

function isSupportedImageType(type) {
    return SUPPORTED_IMAGE_TYPES.has(type.toLowerCase());
}

function getNextPasteY() {

    const bottomY = getContentBottomY();

    return bottomY > 0
        ? Math.ceil(bottomY + PASTE_GAP)
        : PASTE_TOP_MARGIN;

}

function wrapTextToLines(rawText, maxWidth, fontSize) {

    const normalized = rawText.replace(/\r\n?/g, "\n").trim();

    if (!normalized) return [];

    const paragraphs = normalized.split("\n");
    const lines = [];

    ctx.save();
    ctx.font = `400 ${fontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;

    paragraphs.forEach(paragraph => {

        if (!paragraph.trim()) {
            lines.push("");
            return;
        }

        const words = paragraph.split(/(\s+)/);
        let currentLine = "";

        words.forEach(token => {

            if (!token) return;

            const candidate = currentLine + token;

            if (!currentLine || ctx.measureText(candidate).width <= maxWidth) {
                currentLine = candidate;
                return;
            }

            if (currentLine.trim()) {
                lines.push(currentLine.trimEnd());
                currentLine = token.trimStart();
            }

            while (currentLine && ctx.measureText(currentLine).width > maxWidth) {
                let splitIndex = currentLine.length - 1;

                while (splitIndex > 1 &&
                    ctx.measureText(currentLine.slice(0, splitIndex)).width > maxWidth) {
                    splitIndex--;
                }

                lines.push(currentLine.slice(0, splitIndex));
                currentLine = currentLine.slice(splitIndex);
            }

        });

        if (currentLine.trim()) {
            lines.push(currentLine.trimEnd());
        }

    });

    ctx.restore();

    return lines;

}

async function pasteImageBlobs(blobs) {

    if (!blobs || blobs.length === 0) return;

    const maxWidth = PAGE_WIDTH - PASTE_MARGIN_X * 2;
    let nextY = getNextPasteY();
    const addedEntries = [];

    for (const blob of blobs) {
        const image = getCachedImage(blob);
        await waitForImage(image);

        const scale = Math.min(1, maxWidth / image.naturalWidth);
        const width = Math.round(image.naturalWidth * scale);
        const height = Math.round(image.naturalHeight * scale);
        const imageStroke = {
            kind: "image",
            blob,
            x: Math.round((PAGE_WIDTH - width) / 2),
            y: nextY,
            width,
            height
        };

        strokes.push(imageStroke);
        addedEntries.push({
            stroke: imageStroke,
            index: strokes.length - 1
        });

        nextY += height + PASTE_GAP;
    }

    if (addedEntries.length === 0) return;

    undoStack.push({
        type: "add",
        entries: addedEntries
    });
    redoStack = [];

    const lastStroke = addedEntries[addedEntries.length - 1].stroke;
    const lastBottom = lastStroke.y + lastStroke.height;
    const grew = ensurePageHeight(lastBottom + PASTE_BOTTOM_PADDING);

    if (!grew) {
        redrawCanvas();
    }

    updateButtons();
    scheduleSave();
    requestAnimationFrame(() => scrollCanvasYIntoView(lastBottom));
    saveStatus.textContent = addedEntries.length > 1
        ? `Pasted ${addedEntries.length} images`
        : "Image pasted";

}

function pasteTextContent(rawText) {

    const maxWidth = PAGE_WIDTH - PASTE_MARGIN_X * 2;
    const lines = wrapTextToLines(rawText, maxWidth, PASTE_TEXT_FONT_SIZE);

    if (lines.length === 0) {
        saveStatus.textContent = "Clipboard is empty";
        return;
    }

    const y = getNextPasteY();
    const height = Math.max(
        PASTE_TEXT_LINE_HEIGHT,
        lines.length * PASTE_TEXT_LINE_HEIGHT
    );
    const textStroke = {
        kind: "text",
        text: rawText.replace(/\r\n?/g, "\n").trim(),
        lines,
        x: PASTE_MARGIN_X,
        y,
        width: maxWidth,
        height,
        fontSize: PASTE_TEXT_FONT_SIZE,
        lineHeight: PASTE_TEXT_LINE_HEIGHT
    };

    strokes.push(textStroke);
    undoStack.push({
        type: "add",
        entries: [{
            stroke: textStroke,
            index: strokes.length - 1
        }]
    });
    redoStack = [];

    const textBottom = textStroke.y + textStroke.height;
    const grew = ensurePageHeight(textBottom + PASTE_BOTTOM_PADDING);

    if (!grew) {
        redrawCanvas();
    }

    updateButtons();
    scheduleSave();
    requestAnimationFrame(() => scrollCanvasYIntoView(textBottom));
    saveStatus.textContent = "Text pasted";

}

async function readClipboardContent() {

    if (navigator.clipboard && typeof navigator.clipboard.read === "function") {
        const items = await navigator.clipboard.read();
        const imageBlobs = [];
        let plainText = "";

        for (const item of items) {
            const imageType = item.types.find(isSupportedImageType);

            if (imageType) {
                imageBlobs.push(await item.getType(imageType));
            } else if (!plainText && item.types.includes("text/plain")) {
                const textBlob = await item.getType("text/plain");
                plainText = await textBlob.text();
            }
        }

        if (imageBlobs.length > 0) {
            return { type: "images", blobs: imageBlobs };
        }

        if (plainText.trim()) {
            return { type: "text", text: plainText };
        }

        return null;
    }

    if (navigator.clipboard && typeof navigator.clipboard.readText === "function") {
        const plainText = await navigator.clipboard.readText();

        if (plainText.trim()) {
            return { type: "text", text: plainText };
        }

        return null;
    }

    throw new Error("Clipboard access is not available.");

}

function waitForImage(image) {

    if (image.complete) {
        return image.naturalWidth > 0
            ? Promise.resolve(image)
            : Promise.reject(new Error("A pasted image could not be loaded."));
    }

    return new Promise((resolve, reject) => {

        image.addEventListener("load", () => resolve(image), {
            once: true
        });
        image.addEventListener("error", () => reject(
            new Error("A pasted image could not be loaded.")
        ), {
            once: true
        });

    });

}

async function copyPageToClipboard() {

    try {

        if (!navigator.clipboard ||
            typeof navigator.clipboard.write !== "function" ||
            typeof ClipboardItem === "undefined") {
            throw new Error("Image clipboard access is not available.");
        }

        await Promise.all(
            strokes
                .filter(stroke => stroke.kind === "image")
                .map(stroke => waitForImage(
                    getCachedImage(stroke.blob)
                ))
        );

        flushStrokeRender();
        redrawCanvas();

        const exportScale = Math.min(
            1,
            MAX_CANVAS_DIMENSION / pageHeight,
            Math.sqrt(MAX_CANVAS_AREA / (PAGE_WIDTH * pageHeight))
        );
        const exportWidth = Math.max(1, Math.round(PAGE_WIDTH * exportScale));
        const exportHeight = Math.max(1, Math.round(pageHeight * exportScale));

        const exportCanvas = document.createElement("canvas");
        exportCanvas.width = exportWidth;
        exportCanvas.height = exportHeight;

        const exportContext = exportCanvas.getContext("2d");

        if (!exportContext) {
            throw new Error("Unable to prepare the page image.");
        }

        const canvasStyle = getComputedStyle(canvas);
        const rootStyle = getComputedStyle(document.documentElement);
        const canvasRect = canvas.getBoundingClientRect();
        const yScale = canvasRect.height > 0
            ? exportHeight / canvasRect.height
            : exportScale;
        const lineSpacing = 40 * yScale;
        const lineThickness = Math.max(1, yScale);

        exportContext.fillStyle = canvasStyle.backgroundColor;
        exportContext.fillRect(0, 0, exportWidth, exportHeight);
        exportContext.fillStyle =
            rootStyle.getPropertyValue("--rule").trim();

        for (let y = 39 * yScale; y < exportHeight; y += lineSpacing) {
            exportContext.fillRect(
                0,
                y,
                exportWidth,
                lineThickness
            );
        }

        exportContext.drawImage(
            canvas,
            0,
            0,
            exportWidth,
            exportHeight
        );

        const blob = await new Promise((resolve, reject) => {
            exportCanvas.toBlob(result => {
                if (result) {
                    resolve(result);
                } else {
                    reject(new Error("Unable to encode the page image."));
                }
            }, "image/png");
        });

        await navigator.clipboard.write([
            new ClipboardItem({ "image/png": blob })
        ]);

        saveStatus.textContent = "Page image copied";

    } catch (error) {
        console.error("Unable to copy the page image.", error);
        saveStatus.textContent = "Copy unavailable";
    }

}

async function pasteImageFromClipboard() {

    try {

        const content = await readClipboardContent();

        if (!content) {
            saveStatus.textContent = "Clipboard is empty";
            return;
        }

        if (content.type === "images") {
            await pasteImageBlobs(content.blobs);
        } else if (content.type === "text") {
            pasteTextContent(content.text);
        }

    } catch (error) {
        console.error("Unable to paste from the clipboard.", error);
        saveStatus.textContent = "Paste unavailable";
    }

}

copyPageBtn.addEventListener("click", copyPageToClipboard);
pasteImageBtn.addEventListener("click", pasteImageFromClipboard);

document.addEventListener("keydown", event => {

    if (!(event.ctrlKey || event.metaKey) ||
        event.altKey ||
        event.code !== "KeyC" ||
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement) return;

    event.preventDefault();
    copyPageToClipboard();

});

document.addEventListener("paste", event => {

    if (event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement) return;

    const items = event.clipboardData
        ? Array.from(event.clipboardData.items)
        : [];
    const imageBlobs = items
        .filter(item => item.kind === "file" && isSupportedImageType(item.type))
        .map(item => item.getAsFile())
        .filter(Boolean);

    if (imageBlobs.length > 0) {
        event.preventDefault();

        pasteImageBlobs(imageBlobs).catch(error => {
            console.error("Unable to paste a clipboard image.", error);
            saveStatus.textContent = "Paste unavailable";
        });

        return;
    }

    const plainText = event.clipboardData
        ? event.clipboardData.getData("text/plain")
        : "";

    if (plainText && plainText.trim()) {
        event.preventDefault();
        pasteTextContent(plainText);
        return;
    }

    saveStatus.textContent = "Clipboard is empty";

});


// =====================================
// 18. UNDO
// =====================================

undoBtn.addEventListener("click", () => {

    if (!undoStack.length) return;

    const action = undoStack.pop();

    if (action.type === "add") {

        action.entries.forEach(entry => {

            const index = strokes.indexOf(entry.stroke);

            if (index !== -1) {
                strokes.splice(index, 1);
            }

        });

    } else {

        action.entries
            .slice()
            .sort((a, b) => a.index - b.index)
            .forEach(entry => {

                if (!strokes.includes(entry.stroke)) {
                    strokes.splice(
                        Math.min(entry.index, strokes.length),
                        0,
                        entry.stroke
                    );
                }

            });

    }

    redoStack.push(action);

    const nextHeight = getRequiredPageHeight(strokes, MIN_PAGE_HEIGHT);

    if (nextHeight !== pageHeight) {
        pageHeight = nextHeight;

        if (pages[currentIndex]) {
            pages[currentIndex].height = pageHeight;
        }

        syncCanvasAspectRatio();
        resizeCanvas();
    } else {
        redrawCanvas();
    }

    updateButtons();

    scheduleSave();

});


// =====================================
// 19. REDO
// =====================================

redoBtn.addEventListener("click", () => {

    if (!redoStack.length) return;

    const action = redoStack.pop();

    if (action.type === "add") {

        action.entries
            .slice()
            .sort((a, b) => a.index - b.index)
            .forEach(entry => {

                if (!strokes.includes(entry.stroke)) {
                    strokes.splice(
                        Math.min(entry.index, strokes.length),
                        0,
                        entry.stroke
                    );
                }

            });

        undoStack.push(action);

    } else {

        const removedStrokes = new Set(
            action.entries.map(entry => entry.stroke)
        );

        strokes = strokes.filter(
            stroke => !removedStrokes.has(stroke)
        );

        undoStack.push(action);

    }

    const nextHeight = getRequiredPageHeight(strokes, MIN_PAGE_HEIGHT);

    if (nextHeight !== pageHeight) {
        pageHeight = nextHeight;

        if (pages[currentIndex]) {
            pages[currentIndex].height = pageHeight;
        }

        syncCanvasAspectRatio();
        resizeCanvas();
    } else {
        redrawCanvas();
    }

    updateButtons();

    scheduleSave();

});


// =====================================
// 20. UPDATE BUTTONS
// =====================================

function updateButtons() {

    undoBtn.disabled = undoStack.length === 0;

    redoBtn.disabled = redoStack.length === 0;

}


// =====================================
// 21. AUTOMATIC LOCAL SAVING
// =====================================

function scheduleSave() {

    saveStatus.textContent = "Saving...";

    clearTimeout(saveTimer);

    saveTimer = setTimeout(saveCurrentPage, 250);

}


async function saveCurrentPage() {

    if (!db || !pages[currentIndex]) return;

    clearTimeout(saveTimer);

    const page = pages[currentIndex];

    page.strokes = strokes;
    page.height = pageHeight;

    page.updatedAt = new Date().toISOString();

    try {

        await savePageToDB(page);

        saveStatus.textContent = "Saved locally";

    } catch (error) {

        console.error(error);

        saveStatus.textContent = "Save error";

    }

}


// =====================================
// 22. ADD NEW PAGE
// =====================================

addPageBtn.addEventListener("click", async () => {

    await saveCurrentPage();

    const page = createPage();

    try {

        await savePageToDB(page);

        pages.push(page);

        currentIndex = pages.length - 1;

        openCurrentPage();

        saveStatus.textContent = "Saved locally";

    } catch (error) {

        console.error(error);

        saveStatus.textContent = "Save error";

    }

});


// =====================================
// 23. PREVIOUS PAGE
// =====================================

previousPageBtn.addEventListener("click", async () => {

    if (currentIndex <= 0) return;

    await saveCurrentPage();

    currentIndex--;

    openCurrentPage();

});


// =====================================
// 24. NEXT PAGE
// =====================================

nextPageBtn.addEventListener("click", async () => {

    if (currentIndex >= pages.length - 1) return;

    await saveCurrentPage();

    currentIndex++;

    openCurrentPage();

});


// =====================================
// 25. SAVE WHEN PAGE BECOMES HIDDEN
// =====================================

document.addEventListener("visibilitychange", () => {

    if (document.hidden) {

        saveCurrentPage();

    }

});

window.addEventListener("pagehide", () => {

    saveCurrentPage();

});


// =====================================
// 26. HANDLE SCREEN RESIZING
// =====================================

window.addEventListener("resize", resizeCanvas);


// =====================================
// 27. START APPLICATION
// =====================================

initialize();
