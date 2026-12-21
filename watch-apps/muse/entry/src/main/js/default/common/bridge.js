// Mensajería JSON con HuaSideload en el iPhone (Wear Engine P2P).
// Protocolo Muse: el reloj envía {"t":"muse","q":"..."} y el teléfono
// responde {"t":"muse","s":"...","i":parte,"n":total} en partes < 1 KB.
//
// Notas del repo HuaSideload (docs/DEVELOPMENT.md):
//  - '@system.wearengine' NO se importa: el compilador OpenHarmony no lo
//    conoce y la app truena al arrancar. Se carga con requireModule.
//  - La conexión se inicia en la página principal, nunca en la primera
//    página al arrancar (congela el reloj).
//  - Cada mensaje debe pesar menos de ~1 KB.
var PHONE_PACKAGE = '__HUASIDELOAD_PHONE_PACKAGE__'; // build-watch-app.sh lo sustituye por el bundle ID del iPhone (com.sanchezho.huasideload)
var PHONE_FINGERPRINT = 'CA612C488CBB19EE1601EAFFFE084ED6AC674AF264A861D9101CF1A3A191693E'; // WatchAppBridge.phoneFingerprint

var api = null;
var ready = false;
var starting = false;
var failed = false;
var listener = null;
var queue = [];

function noop() {}

function receive(data) {
    if (!data || data.isRegister || data.isFileType || !listener) {
        return;
    }
    var message = null;
    try {
        message = JSON.parse(typeof data === 'string' ? data : data.message);
    } catch (e) {
        return;
    }
    if (message && message.t) {
        listener(message);
    }
}

function deliver(item) {
    try {
        api.sendMsg({
            deviceId: 'remote',
            bundleName: PHONE_PACKAGE,
            abilityName: '',
            message: JSON.stringify(item.message),
            success: function () { if (item.done) { item.done(true); } },
            fail: function () { if (item.done) { item.done(false); } }
        });
    } catch (e) {
        if (item.done) { item.done(false); }
    }
}

function giveUp(report, problem) {
    starting = false;
    failed = true;
    var pending = queue;
    queue = [];
    for (var i = 0; i < pending.length; i++) {
        if (pending[i].done) { pending[i].done(false); }
    }
    report(problem);
}

function start(report) {
    report = report || noop;
    if (ready || starting) {
        return;
    }
    starting = true;
    failed = false;
    setTimeout(function () {
        var wearengine = null;
        try {
            wearengine = requireModule('@system.wearengine');
        } catch (e) {
            wearengine = null;
        }
        var version = 0;
        if (wearengine && wearengine.getWearEngineVersion) {
            try {
                wearengine.getWearEngineVersion({
                    sdkVersion: '3',
                    complete: function (text) {
                        var parts = String(text || '').split('.');
                        version = parseInt(parts[parts.length - 1], 10) || 0;
                    }
                });
            } catch (e) {
                report('version unknown');
            }
        }
        setTimeout(function () {
            if (wearengine && wearengine.setPackageName) {
                try {
                    wearengine.setPackageName({ appName: PHONE_PACKAGE, complete: noop, fail: noop });
                    wearengine.setFingerprint({ appName: PHONE_PACKAGE, appCert: PHONE_FINGERPRINT, complete: noop, fail: noop });
                } catch (e) {
                    report('could not set package');
                }
            }
            setTimeout(function () {
                api = (version >= 401 && wearengine) ? wearengine
                    : (typeof FeatureAbility !== 'undefined' ? FeatureAbility : wearengine);
                if (!api) {
                    giveUp(report, 'no messaging API');
                    return;
                }
                try {
                    api.subscribeMsg({ success: receive, fail: noop });
                } catch (e) {
                    giveUp(report, 'cannot subscribe');
                    return;
                }
                ready = true;
                var pending = queue;
                queue = [];
                for (var i = 0; i < pending.length; i++) {
                    deliver(pending[i]);
                }
                report('');
            }, 50);
        }, 50);
    }, 50);
}

export default {
    start: start,
    listen: function (fn) { listener = fn; },
    send: function (message, done) {
        if (ready) {
            deliver({ message: message, done: done });
        } else if (failed) {
            if (done) { done(false); }
        } else {
            queue.push({ message: message, done: done });
        }
    }
};
