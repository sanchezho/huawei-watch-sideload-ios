import router from '@system.router';

// Pantalla inicial simple: la conexión con el teléfono se inicia en la página
// principal, no al arrancar (iniciarla en la primera página congela el reloj,
// según docs/DEVELOPMENT.md del repo HuaSideload).
export default {
    data: {},
    onShow: function () {
        setTimeout(function () {
            router.replace({ uri: 'pages/main/main' });
        }, 400);
    }
};
