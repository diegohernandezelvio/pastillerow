import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getDatabase,
  ref,
  set,
  push,
  onValue,
  remove,
  get
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";

const firebaseConfig = {
  apiKey: "AIzaSyDfkW7gfKGnjqf7eyvyzKIfOpKHFOGpc-A",
  authDomain: "pastillerow.firebaseapp.com",
  databaseURL: "https://pastillerow-default-rtdb.firebaseio.com",
  projectId: "pastillerow",
  storageBucket: "pastillerow.firebasestorage.app",
  messagingSenderId: "304503249724",
  appId: "1:304503249724:web:05d3273ec977b218889c39"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getDatabase(app);

let usuarioActual = null;
let dispositivoActivo = "";
let dispositivoBLE = null;
let caracteristicaHM10 = null;

// 1. NAVEGACIÓN ENTRE VISTAS
window.mostrarVista = (vista) => {
  ["tienda", "config", "mantencion"].forEach((v) => {
    document.getElementById(`vista-${v}`).classList.add("hidden");
    const btn = document.getElementById(`btn-${v}`);
    btn.classList.remove("bg-teal-600", "text-white", "shadow-sm");
    btn.classList.add("text-slate-600");
  });
  document.getElementById(`vista-${vista}`).classList.remove("hidden");
  const activeBtn = document.getElementById(`btn-${vista}`);
  activeBtn.classList.add("bg-teal-600", "text-white", "shadow-sm");
  activeBtn.classList.remove("text-slate-600");
};

// 2. CONEXIÓN WEB BLUETOOTH CON MÓDULO HM-10 (UUID 0xFFE0 / 0xFFE1)
window.conectarBluetooth = async () => {
  if (!navigator.bluetooth) {
    return alert("Tu navegador no soporta Web Bluetooth. Abre esta página en Google Chrome o Microsoft Edge (PC o Android).");
  }

  // Si ya estaba conectado, desconectar
  if (dispositivoBLE && dispositivoBLE.gatt.connected) {
    dispositivoBLE.gatt.disconnect();
    return;
  }

  try {
    dispositivoBLE = await navigator.bluetooth.requestDevice({
      filters: [{ services: [0xFFE0] }],
      optionalServices: [0xFFE0]
    });

    dispositivoBLE.addEventListener("gattserverdisconnected", () => {
      caracteristicaHM10 = null;
      document.getElementById("btn-ble").innerHTML = "<span>🔵 Conectar Pastillero (Bluetooth HM-10)</span>";
      document.getElementById("ble-status-banner").classList.add("hidden");
    });

    const server = await dispositivoBLE.gatt.connect();
    const service = await server.getPrimaryService(0xFFE0);
    caracteristicaHM10 = await service.getCharacteristic(0xFFE1);

    // Escuchar respuestas que envíe el pastillero por Serial (opcional)
    await caracteristicaHM10.startNotifications();
    caracteristicaHM10.addEventListener("characteristicvaluechanged", (event) => {
      const msg = new TextDecoder().decode(event.target.value).trim();
      console.log("Respuesta desde MediSync:", msg);
    });

    document.getElementById("btn-ble").innerHTML = `<span>🟢 Conectado: ${dispositivoBLE.name || "HM-10"} (Desconectar)</span>`;
    const banner = document.getElementById("ble-status-banner");
    banner.classList.remove("hidden");
    banner.innerHTML = `
      <div class="flex flex-wrap justify-between items-center gap-2">
        <span>✅ Conectado por Bluetooth al módulo <strong>${dispositivoBLE.name || "HM-10"}</strong>. Reloj sincronizado.</span>
        <button onclick="sincronizarTodoBluetooth()" class="bg-blue-700 hover:bg-blue-800 text-white px-3 py-1 rounded-lg text-xs font-bold">
          Reenviar todos los horarios
        </button>
      </div>
    `;

    // Sincronizar hora actual del sistema con el RTC DS3231 del pastillero
    await sincronizarRelojActual();

    // Si hay un ID cargado, enviar todos los horarios guardados
    if (dispositivoActivo) {
      await window.sincronizarTodoBluetooth();
    }
  } catch (error) {
    if (error.name !== "NotFoundError") {
      alert("No se pudo conectar al módulo Bluetooth HM-10: " + error.message);
    }
  }
};

// Envía la cadena en paquetes de máximo 20 bytes (límite estándar BLE del HM-10)
async function enviarPorBluetooth(comandoTexto) {
  if (!caracteristicaHM10) return false;
  const encoder = new TextEncoder();
  const data = encoder.encode(comandoTexto + "\n");
  const chunkSize = 20;

  for (let i = 0; i < data.length; i += chunkSize) {
    const chunk = data.slice(i, i + chunkSize);
    await caracteristicaHM10.writeValue(chunk);
    await new Promise((r) => setTimeout(r, 40)); // Pequeña pausa para el buffer UART del HM-10
  }
  return true;
}

async function sincronizarRelojActual() {
  const ahora = new Date();
  const dias = ["DOM", "LUN", "MAR", "MIE", "JUE", "VIE", "SAB"];
  const diaStr = dias[ahora.getDay()];
  const pad = (n) => String(n).padStart(2, "0");
  const comandoHora = `TIME:${ahora.getFullYear()}-${pad(ahora.getMonth() + 1)}-${pad(ahora.getDate())}-${pad(ahora.getHours())}-${pad(ahora.getMinutes())}-${pad(ahora.getSeconds())}-${diaStr}`;
  await enviarPorBluetooth(comandoHora);
}

window.sincronizarTodoBluetooth = async () => {
  if (!caracteristicaHM10) return alert("Primero conecta el pastillero por Bluetooth.");
  await sincronizarRelojActual();

  if (!dispositivoActivo) return;
  const snap = await get(ref(db, `dispositivos/${dispositivoActivo}`));
  const info = snap.val();
  if (!info) return;

  await enviarPorBluetooth("CLEAR");
  if (info.horarios) {
    for (const item of Object.values(info.horarios)) {
      if (item.activo !== false) {
        await enviarPorBluetooth(`SET:${item.dia}:${item.hora}`);
      }
    }
  }
  if (info.config) {
    await enviarPorBluetooth(`CFG:${info.config.buzzer ? 1 : 0}:${info.config.sensor_ir ? 1 : 0}:${info.config.tiempo_rebloqueo_seg || 15}`);
  }
  alert("¡Reloj, horarios y parámetros sincronizados por Bluetooth con el pastillero!");
};

// 3. AUTENTICACIÓN DE USUARIOS
window.registrarUsuario = async () => {
  const email = document.getElementById("auth-email").value.trim();
  const pass = document.getElementById("auth-pass").value;
  try {
    await createUserWithEmailAndPassword(auth, email, pass);
  } catch (e) {
    document.getElementById("auth-msg").innerText = "Error: " + e.message;
  }
};

window.iniciarSesion = async () => {
  const email = document.getElementById("auth-email").value.trim();
  const pass = document.getElementById("auth-pass").value;
  try {
    await signInWithEmailAndPassword(auth, email, pass);
  } catch (e) {
    document.getElementById("auth-msg").innerText = "Error: " + e.message;
  }
};

window.cerrarSesion = () => signOut(auth);

onAuthStateChanged(auth, (user) => {
  usuarioActual = user;
  if (user) {
    document.getElementById("user-status").innerText = user.email;
    document.getElementById("auth-box").classList.add("hidden");
    document.getElementById("dashboard-box").classList.remove("hidden");
    document.getElementById("usuario-correo-label").innerText = "Cuenta: " + user.email;
    escucharMantenciones();
  } else {
    document.getElementById("user-status").innerText = "Invitado";
    document.getElementById("auth-box").classList.remove("hidden");
    document.getElementById("dashboard-box").classList.add("hidden");
  }
});

// 4. COMPRAS Y MERCADO PAGO CHILE (CHECKOUT PRO)
window.abrirModalCompra = () => document.getElementById("modal-compra").classList.remove("hidden");
window.cerrarModalCompra = () => document.getElementById("modal-compra").classList.add("hidden");

window.confirmarCompra = async () => {
  const nombre = document.getElementById("compra-nombre").value.trim();
  const direccion = document.getElementById("compra-direccion").value.trim();
  const telefono = document.getElementById("compra-telefono").value.trim();
  if (!nombre || !direccion) return alert("Completa tu nombre y dirección de despacho.");

  const nuevoId = "MS-2026-" + Math.floor(1000 + Math.random() * 9000);

  await set(ref(db, `pedidos/${nuevoId}`), {
    comprador: nombre,
    direccion,
    telefono,
    monto_clp: 29990,
    estado_pago: "pendiente",
    uid: usuarioActual ? usuarioActual.uid : "invitado",
    fecha: new Date().toISOString()
  });

  try {
    const res = await fetch("/api/crear-pago", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        pedidoId: nuevoId,
        nombre,
        email: usuarioActual ? usuarioActual.email : ""
      })
    });

    const data = await res.json();
    if (data.init_point) {
      window.location.href = data.init_point;
    } else {
      alert("Error al iniciar pago: " + JSON.stringify(data.error));
    }
  } catch (err) {
    alert("Error de conexión con la pasarela de pago: " + err.message);
  }
};

// 5. CONFIGURACIÓN DE HORARIOS Y HARDWARE
window.cargarConfigDispositivo = () => {
  const id = document.getElementById("input-device-id").value.trim().toUpperCase();
  if (!id) return alert("Ingresa el ID de tu pastillero (ej. MS-2026-1234)");
  dispositivoActivo = id;

  onValue(ref(db, `dispositivos/${id}/horarios`), (snapshot) => {
    const lista = document.getElementById("lista-horarios");
    lista.innerHTML = "";
    const data = snapshot.val();
    if (!data) {
      lista.innerHTML = "<li class='text-xs text-slate-400'>Sin horarios programados aún.</li>";
      return;
    }
    Object.entries(data).forEach(([key, item]) => {
      const li = document.createElement("li");
      li.className = "flex justify-between items-center bg-slate-50 px-3 py-2 rounded-xl border";
      li.innerHTML = `
        <span><strong>${item.dia}</strong> • ${item.hora} — ${item.medicamento}</span>
        <button onclick="eliminarHorario('${key}', '${item.dia}', '${item.hora}')" class="text-red-500 text-xs font-bold">Eliminar</button>
      `;
      lista.appendChild(li);
    });
  });

  onValue(ref(db, `dispositivos/${id}/config`), (snapshot) => {
    const cfg = snapshot.val();
    if (!cfg) return;
    document.getElementById("cfg-buzzer").checked = cfg.buzzer !== false;
    document.getElementById("cfg-ir").checked = cfg.sensor_ir !== false;
    document.getElementById("cfg-tiempo").value = cfg.tiempo_rebloqueo_seg || 15;
  });
};

window.agregarHorario = async () => {
  const dia = document.getElementById("toma-dia").value;
  const hora = document.getElementById("toma-hora").value;
  const medicamento = document.getElementById("toma-med").value.trim();
  if (!hora || !medicamento) return alert("Ingresa hora y nombre del fármaco.");

  if (!dispositivoActivo && !caracteristicaHM10) {
    return alert("Ingresa un ID de pastillero o conéctate por Bluetooth HM-10 primero.");
  }

  if (dispositivoActivo) {
    const nuevoRef = push(ref(db, `dispositivos/${dispositivoActivo}/horarios`));
    await set(nuevoRef, { dia, hora, medicamento, activo: true });
  }

  const enviado = await enviarPorBluetooth(`SET:${dia}:${hora}`);
  document.getElementById("toma-med").value = "";
  if (enviado) {
    alert(`Horario ${dia} ${hora} guardado y enviado por Bluetooth al pastillero.`);
  }
};

window.eliminarHorario = async (key, dia, hora) => {
  if (dispositivoActivo) {
    await remove(ref(db, `dispositivos/${dispositivoActivo}/horarios/${key}`));
  }
  await enviarPorBluetooth(`DEL:${dia}:${hora}`);
};

window.guardarParametros = async () => {
  const buzzer = document.getElementById("cfg-buzzer").checked;
  const sensor_ir = document.getElementById("cfg-ir").checked;
  const tiempo = Number(document.getElementById("cfg-tiempo").value);

  if (!dispositivoActivo && !caracteristicaHM10) {
    return alert("Ingresa un ID de pastillero o conéctate por Bluetooth HM-10 primero.");
  }

  if (dispositivoActivo) {
    await set(ref(db, `dispositivos/${dispositivoActivo}/config`), {
      buzzer,
      sensor_ir,
      tiempo_rebloqueo_seg: tiempo
    });
  }

  const enviado = await enviarPorBluetooth(`CFG:${buzzer ? 1 : 0}:${sensor_ir ? 1 : 0}:${tiempo}`);
  alert("Parámetros actualizados" + (enviado ? " y enviados por Bluetooth al pastillero." : "."));
};

// 6. MANTENCIÓN Y SOPORTE
window.enviarMantencion = async () => {
  if (!usuarioActual) return alert("Inicia sesión en 'Configurar Pastillero' para registrar mantenciones.");
  const dispositivo = document.getElementById("mant-device").value.trim().toUpperCase();
  const tipo = document.getElementById("mant-tipo").value;
  const descripcion = document.getElementById("mant-desc").value.trim();
  if (!dispositivo || !descripcion) return alert("Completa el ID del dispositivo y la descripción.");

  const ticketRef = push(ref(db, "mantenciones"));
  await set(ticketRef, {
    uid: usuarioActual.uid,
    email: usuarioActual.email,
    dispositivo,
    tipo,
    descripcion,
    estado: "Recibido",
    fecha: new Date().toLocaleDateString("es-CL")
  });

  document.getElementById("mant-desc").value = "";
  alert("Solicitud de mantención enviada correctamente.");
};

function escucharMantenciones() {
  onValue(ref(db, "mantenciones"), (snapshot) => {
    const contenedor = document.getElementById("lista-mantenciones");
    contenedor.innerHTML = "";
    const data = snapshot.val();
    if (!data) {
      contenedor.innerHTML = "<p class='text-xs text-slate-400'>No hay solicitudes registradas.</p>";
      return;
    }
    Object.values(data)
      .filter((t) => t.uid === usuarioActual?.uid)
      .forEach((t) => {
        const div = document.createElement("div");
        div.className = "p-3.5 rounded-xl border bg-slate-50 flex justify-between items-center";
        div.innerHTML = `
          <div>
            <p class="font-semibold text-slate-800">${t.dispositivo} — ${t.tipo}</p>
            <p class="text-xs text-slate-500">${t.descripcion} (${t.fecha})</p>
          </div>
          <span class="text-xs font-bold px-2.5 py-1 rounded-full bg-amber-100 text-amber-800">${t.estado}</span>
        `;
        contenedor.appendChild(div);
      });
  });
}

// 7. VERIFICACIÓN AUTOMÁTICA AL VOLVER DE MERCADO PAGO
window.addEventListener("DOMContentLoaded", async () => {
  const params = new URLSearchParams(window.location.search);
  const estadoPago = params.get("pago");
  const pedidoId = params.get("id");

  if (estadoPago === "aprobado" && pedidoId) {
    await set(ref(db, `pedidos/${pedidoId}/estado_pago`), "aprobado");
    await set(ref(db, `dispositivos/${pedidoId}/config`), {
      buzzer: true,
      sensor_ir: true,
      tiempo_rebloqueo_seg: 15
    });

    alert(`¡Pago aprobado con éxito!\n\nEl ID de tu MediSync es: ${pedidoId}\nYa puedes configurarlo.`);
    document.getElementById("input-device-id").value = pedidoId;
    window.history.replaceState({}, document.title, "/");
    mostrarVista("config");
  } else if (estadoPago === "fallido") {
    alert("El pago no pudo completarse. Puedes intentarlo nuevamente.");
    window.history.replaceState({}, document.title, "/");
  }
});