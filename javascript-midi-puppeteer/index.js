const { spawn } = require("node:child_process");
const readline = require("node:readline");
const path = require("node:path");
const puppeteer = require("puppeteer");

const DOTNET_PROJECT =
    "C:\\Programacion\\hx-midi-dotnet\\hx-midi-dotnet.csproj";

/*
 * Mapeo:
 *
 * CC 80 → inicio
 * CC 81 → 1:35
 * CC 82 → 2:50
 * CC 83 → play / pausa
 * CC 84 → retroceder 5 segundos
 * CC 85 → avanzar 5 segundos
 */
const markers = new Map([
    [80, process.argv[3] || 0],
    [81, process.argv[4] || 0],
    [82, process.argv[5] || 0],
    [83, process.argv[6] || 0],
    [84, process.argv[7] || 0]
    /*[85, process.argv[8] || 0]*/
]);

let browser = null;
let midiProcess = null;

async function main() {
    browser = await puppeteer.launch({
        headless: false,

        /*
         * Mantiene cookies y configuración entre ejecuciones,
         * pero usa un perfil separado del Chrome normal.
         */
        userDataDir: path.resolve(
            __dirname,
            ".bandcamp-chrome-profile"
        ),

        defaultViewport: null,

        args: [
            "--start-maximized",

            /*
             * Evita que audio.play() sea rechazado por la política
             * de reproducción automática durante esta POC.
             */
            "--autoplay-policy=no-user-gesture-required"
        ]
    });

    const pages = await browser.pages();
    const firstPage = pages[0];

    if (firstPage && firstPage.url() === "about:blank") {
        
        //URL param[2]
        await firstPage.goto(process.argv[2], {
            waitUntil: "domcontentloaded"
        });
    }

    startMidiListener();

    console.log("");
    console.log("Controlador iniciado.");
    console.log("Abrí la canción de Bandcamp en esa ventana.");
    console.log("Presioná Ctrl+C para finalizar.");
}

function startMidiListener() {
    midiProcess = spawn(
        "dotnet",
        [
            "run",
            "--project",
            DOTNET_PROJECT,
            "--no-build"
        ],
        {
            windowsHide: true,
            stdio: [
                "ignore",
                "pipe",
                "pipe"
            ]
        }
    );

    const output = readline.createInterface({
        input: midiProcess.stdout,
        crlfDelay: Infinity
    });

    output.on("line", line => {
        let midiEvent;

        try {
            midiEvent = JSON.parse(line);
        } catch {
            console.log("[.NET]", line);
            return;
        }

        handleMidiEvent(midiEvent).catch(error => {
            console.error(
                "[MIDI action error]",
                error.message
            );
        });
    });

    midiProcess.stderr.on("data", data => {
        console.error(
            "[.NET error]",
            data.toString().trim()
        );
    });

    midiProcess.on("exit", code => {
        console.log(
            `El listener MIDI terminó con código ${code}.`
        );
    });
}

async function handleMidiEvent(event) {
    if (event.type === "devices") {
        console.log(
            `[MIDI] ${event.count} entradas detectadas.`
        );

        return;
    }

    if (event.type === "opening") {
        console.log(
            `[MIDI] Abriendo ${event.endpointName}...`
        );

        return;
    }

    if (event.type === "ready") {
        console.log(
            `[MIDI] Escuchando ${event.endpointName}.`
        );

        return;
    }

    if (event.type === "error") {
        console.error(
            "[MIDI listener]",
            event.message
        );

        return;
    }

    if (event.type !== "controlChange") {
        console.log("[MIDI]", event);
        return;
    }

    console.log(
        `[MIDI] Canal ${event.channel}, ` +
        `CC ${event.controller}, ` +
        `valor ${event.value}`
    );

    /*
     * Ignoramos el mensaje de liberación del switch.
     */
    if (event.value === 0) {
        return;
    }

    if (markers.has(event.controller)) {
        const seconds =
            markers.get(event.controller);

        const result =
            await seekBandcamp(seconds, true);

        console.log(
            `[Bandcamp] Posición: ` +
            `${result.currentTime.toFixed(1)} s`
        );

        return;
    }

    switch (event.controller) {
        case 83:
            await toggleBandcampPlayback();
            break;

        case 84:
            await changeBandcampPosition(-5);
            break;

        case 85:
            await changeBandcampPosition(5);
            break;

        case 99:
            await toggleBandcampPlayback();
            break; 

        default:
            console.log(
                `[MIDI] CC ${event.controller} sin acción.`
            );
            break;
    }
}

async function findBandcampPage() {
    const pages = await browser.pages();

    const bandcampPages = pages.filter(page => {
        try {
            const url = new URL(page.url());

            return (
                url.hostname === "bandcamp.com" ||
                url.hostname.endsWith(".bandcamp.com")
            );
        } catch {
            return false;
        }
    });

    if (bandcampPages.length === 0) {
        throw new Error(
            "No hay ninguna pestaña de Bandcamp abierta."
        );
    }

    /*
     * Preferimos una pestaña que ya tenga un audio.
     */
    for (const page of bandcampPages) {
        const hasAudio = await page.evaluate(() =>
            Boolean(document.querySelector("audio"))
        );

        if (hasAudio) {
            return page;
        }
    }

    return bandcampPages[0];
}

async function seekBandcamp(
    seconds,
    playAfterSeek = true
) {
    const page = await findBandcampPage();

    return page.evaluate(
        async ({ seconds, playAfterSeek }) => {
            const audios =
                [...document.querySelectorAll("audio")];

            const audio =
                audios.find(item => !item.paused) ??
                audios.find(item =>
                    Boolean(
                        item.currentSrc ||
                        item.src
                    )
                ) ??
                audios[0];

            if (!audio) {
                throw new Error(
                    "No se encontró un elemento <audio>. " +
                    "Iniciá una canción en Bandcamp primero."
                );
            }

            if (
                audio.readyState <
                HTMLMediaElement.HAVE_METADATA
            ) {
                await new Promise(
                    (resolve, reject) => {
                        const timeout = setTimeout(
                            () => reject(
                                new Error(
                                    "Timeout cargando metadatos."
                                )
                            ),
                            5000
                        );

                        audio.addEventListener(
                            "loadedmetadata",
                            () => {
                                clearTimeout(timeout);
                                resolve();
                            },
                            { once: true }
                        );

                        audio.addEventListener(
                            "error",
                            () => {
                                clearTimeout(timeout);
                                reject(
                                    new Error(
                                        "Error cargando audio."
                                    )
                                );
                            },
                            { once: true }
                        );
                    }
                );
            }

            const maximum =
                Number.isFinite(audio.duration)
                    ? audio.duration
                    : seconds;

            audio.currentTime = Math.min(
                Math.max(0, seconds),
                maximum
            );

            if (playAfterSeek) {
                await audio.play();
            }

            return {
                currentTime: audio.currentTime,
                duration: audio.duration,
                paused: audio.paused
            };
        },
        {
            seconds,
            playAfterSeek
        }
    );
}

async function toggleBandcampPlayback() {
    const page = await findBandcampPage();

    const result = await page.evaluate(async () => {
        const audio =
            [...document.querySelectorAll("audio")]
                .find(item => !item.paused) ??
            [...document.querySelectorAll("audio")]
                .find(item =>
                    Boolean(item.currentSrc || item.src)
                ) ??
            document.querySelector("audio");

        if (!audio) {
            throw new Error(
                "No se encontró el audio de Bandcamp."
            );
        }

        if (audio.paused) {
            await audio.play();
        } else {
            audio.pause();
        }

        return {
            paused: audio.paused,
            currentTime: audio.currentTime
        };
    });

    console.log(
        result.paused
            ? "[Bandcamp] Pausa"
            : "[Bandcamp] Reproduciendo"
    );
}

async function changeBandcampPosition(deltaSeconds) {
    const page = await findBandcampPage();

    const result = await page.evaluate(
        delta => {
            const audio =
                [...document.querySelectorAll("audio")]
                    .find(item => !item.paused) ??
                [...document.querySelectorAll("audio")]
                    .find(item =>
                        Boolean(
                            item.currentSrc ||
                            item.src
                        )
                    ) ??
                document.querySelector("audio");

            if (!audio) {
                throw new Error(
                    "No se encontró el audio de Bandcamp."
                );
            }

            const maximum =
                Number.isFinite(audio.duration)
                    ? audio.duration
                    : audio.currentTime + delta;

            audio.currentTime = Math.min(
                Math.max(
                    0,
                    audio.currentTime + delta
                ),
                maximum
            );

            return {
                currentTime: audio.currentTime
            };
        },
        deltaSeconds
    );

    console.log(
        `[Bandcamp] Nueva posición: ` +
        `${result.currentTime.toFixed(1)} s`
    );
}

async function shutdown() {
    console.log("\nCerrando controlador...");

    if (
        midiProcess &&
        !midiProcess.killed
    ) {
        midiProcess.kill();
    }

    if (browser) {
        await browser.close();
    }
}

process.on("SIGINT", async () => {
    await shutdown();
    process.exit(0);
});

process.on("SIGTERM", async () => {
    await shutdown();
    process.exit(0);
});

process.on("uncaughtException", async error => {
    console.error(error);
    await shutdown();
    process.exit(1);
});

main().catch(async error => {
    console.error(error);
    await shutdown();
    process.exit(1);
});