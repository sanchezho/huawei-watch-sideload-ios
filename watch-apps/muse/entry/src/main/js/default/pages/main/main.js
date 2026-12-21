import bridge from '../../common/bridge.js';

// Muse en el reloj: botones de preguntas rápidas y respuesta paginada.
// Envía {"t":"muse","q":"..."}; recibe {"t":"muse","s":"...","i":0,"n":3}
// en partes (cada mensaje < 1 KB) y las junta antes de paginar.
var PAGE_CHARS = 170;

function paginate(text) {
    var pages = [];
    var rest = String(text || '');
    while (rest.length > PAGE_CHARS) {
        var cut = rest.lastIndexOf(' ', PAGE_CHARS);
        if (cut < 60) {
            cut = PAGE_CHARS;
        }
        pages.push(rest.substring(0, cut));
        rest = rest.substring(cut).replace(/^\s+/, '');
    }
    if (rest.length > 0 || pages.length === 0) {
        pages.push(rest);
    }
    return pages;
}

export default {
    data: {
        view: 'menu',          // 'menu' | 'answer'
        status: 'Toca una pregunta',
        answerText: '',
        pageLabel: '',
        hasPrev: false,
        hasNext: false
    },
    pages: [],
    pageIndex: 0,
    parts: [],
    partsTotal: 0,
    waiting: false,
    waitingTimer: null,

    onInit: function () {
        var that = this;
        try {
            requireModule('@system.brightness').setKeepScreenOn({ keepScreenOn: true });
        } catch (e) {}
        bridge.listen(function (message) {
            if (message.t === 'muse') {
                that.onAnswerPart(message);
            }
        });
        bridge.start(function (problem) {
            if (problem) {
                that.status = 'Sin enlace: ' + problem;
            }
        });
    },
    onDestroy: function () {
        this.clearWaitingTimer();
        bridge.listen(null);
    },
    clearWaitingTimer: function () {
        if (this.waitingTimer !== null) {
            clearTimeout(this.waitingTimer);
            this.waitingTimer = null;
        }
    },

    ask: function (question) {
        if (this.waiting) {
            return;
        }
        var that = this;
        this.waiting = true;
        this.parts = [];
        this.partsTotal = 0;
        this.status = 'Preguntando a Muse…';
        this.clearWaitingTimer();
        this.waitingTimer = setTimeout(function () {
            that.waitingTimer = null;
            if (that.waiting) {
                that.waiting = false;
                that.parts = [];
                that.partsTotal = 0;
                that.status = 'Sin respuesta. Toca de nuevo.';
            }
        }, 120000);
        bridge.send({ t: 'muse', q: question }, function (ok) {
            if (!ok) {
                that.clearWaitingTimer();
                that.waiting = false;
                that.status = 'No llegué al teléfono. ¿HuaSideload abierto?';
            } else {
                that.status = 'Muse está pensando…';
            }
        });
    },
    askDay: function () { this.ask('¿Cómo va mi día?'); },
    askMatters: function () { this.ask('Asuntos de hoy'); },
    askDeadline: function () { this.ask('Próximo vencimiento'); },
    askHello: function () { this.ask('Salúdame'); },

    onAnswerPart: function (message) {
        var total = message.n || 1;
        var index = message.i || 0;
        if (this.partsTotal !== total) {
            this.parts = [];
            this.partsTotal = total;
        }
        this.parts[index] = message.s || '';
        var received = 0;
        for (var i = 0; i < total; i++) {
            if (this.parts[i] !== undefined) {
                received++;
            }
        }
        this.status = 'Recibiendo… ' + received + '/' + total;
        if (received < total) {
            return;
        }
        this.clearWaitingTimer();
        this.waiting = false;
        this.pages = paginate(this.parts.join(''));
        this.pageIndex = 0;
        this.view = 'answer';
        this.showPage();
    },

    showPage: function () {
        this.answerText = this.pages[this.pageIndex] || '';
        this.pageLabel = (this.pageIndex + 1) + ' / ' + this.pages.length;
        this.hasPrev = this.pageIndex > 0;
        this.hasNext = this.pageIndex < this.pages.length - 1;
    },
    prevPage: function () {
        if (this.pageIndex > 0) {
            this.pageIndex--;
            this.showPage();
        }
    },
    nextPage: function () {
        if (this.pageIndex < this.pages.length - 1) {
            this.pageIndex++;
            this.showPage();
        }
    },
    backToMenu: function () {
        this.view = 'menu';
        this.status = 'Toca una pregunta';
    }
};
