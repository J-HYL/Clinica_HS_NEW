// modules/classes/DB_API.js
// Migración de IndexedDB a MySQL vía PHP
// Este archivo usa fetch contra el endpoint DB.php

import { modalAppointmentStateInput, modalMedicoInput } from "../selectores.js";
import { reloadPage, goToControlPage } from "../funciones.js";
import Alert from "../components/Alert.js";

class DB {
  baseUrl = '/api/DB.php';

  /**
   * Obtiene todas las visitas de un cliente específico
   * @param {number} clientId - ID del cliente
   * @returns {Promise<Array>} Array de visitas del cliente
   */
  async getVisitsByClientId(clientId) {
    try {
      const response = await fetch(`${this.baseUrl}?table=visits&client_id=${clientId}`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include'
      });
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      const data = await response.json();
      return data.data || [];
    } catch (error) {
      console.error('Error fetching visits by client ID:', error);
      return [];
    }
  }

  /**
   * Obtiene TODAS las visitas (todas las clínicas de la sesión), con nombre de
   * paciente y de tratamiento incluidos. Para la vista global de visitas.
   * @returns {Promise<Array>} Array de visitas
   */
  async getAllVisits() {
    try {
      const response = await fetch(`${this.baseUrl}?table=visits`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include'
      });
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      const data = await response.json();
      return data.data || [];
    } catch (error) {
      console.error('Error fetching all visits:', error);
      return [];
    }
  }

  /**
   * Obtiene una visita específica por su ID
   * @param {number} visitId - ID de la visita
   * @returns {Promise<Object|null>} Datos de la visita o null
   */
  static async getVisit(visitId) {
    try {
      const response = await fetch(`${this.baseUrl}?table=visits&id=${visitId}`, {
        method: 'GET',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include'
      });
      if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
      const data = await response.json();
      return data.data || null;
    } catch (error) {
      console.error('Error fetching visit:', error);
      return null;
    }
  }

  async uploadFile(table, formData) {
    const url = `${this.baseUrl}?table=${table}`;
    const res = await fetch(url, {
      method: 'POST',
      body: formData,
      credentials: 'include'
    });
    if (!res.ok) {
      const errorData = await res.json().catch(() => ({ message: res.statusText }));
      throw new Error(`Error al subir archivo a ${table}: ${errorData.error || errorData.message}`);
    }
    return res.json();
  }

  async getRecords(table) {
    const url = `${this.baseUrl}?table=${table}`;
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error(`Error al obtener datos de ${table}`);
    const data = await res.json();
    return this._normalizeDatesArray(data);
  }

  async getRecordsP(table, id = null) {
    let url = `${this.baseUrl}?table=${table}`;
    if (table === 'payments' && id) url += `&treatment_id=${id}`;
    if (table === 'images' && id) url += `&tratamiento_id=${id}`;
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error(`Error al obtener datos de ${table}`);
    const data = await res.json();
    return this._normalizeDatesArray(data);
  }

  async getRecord(table, id) {
    const url = `${this.baseUrl}?table=${table}&id=${id}`;
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error(`Error obteniendo ${table} id=${id}`);
    const record = await res.json();
    if (!record || Object.keys(record).length === 0) throw new Error(`No se encontró ${table} con id=${id}`);
    if (record.fecha) record.fecha = record.fecha.replace(' ', 'T').slice(0, 16);
    return record;
  }

  /**
   * Busca un elemento de inventario por su código escaneado (barras o QR).
   * @param {string} codigo
   * @returns {Promise<Object|null>} null si no hay ninguno con ese código
   */
  async getInventarioByCodigo(codigo) {
    const params = new URLSearchParams({ table: 'inventario', codigo });
    const res = await fetch(`${this.baseUrl}?${params}`, { credentials: 'include' });
    if (res.status === 404) return null;   // código sin asignar: no es un error
    if (!res.ok) throw new Error('Error al buscar el código en el inventario');
    return res.json();
  }

  async addRegister(table, payload) {
    const url = `${this.baseUrl}?table=${table}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(payload)
    });
    const text = await res.text();
    try {
      const data = JSON.parse(text);
      if (!res.ok) throw new Error(data.error || JSON.stringify(data));
      return data;
    } catch {
      throw new Error(text);
    }
  }

  async editRecord(table, id, payload) {
    const url = `${this.baseUrl}?table=${table}&id=${id}`;
    const res = await fetch(url, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(payload)
    });
    const text = await res.text();
    try {
      const data = JSON.parse(text);
      if (!res.ok) throw new Error(data.error || JSON.stringify(data));
      return data;
    } catch {
      throw new Error(text);
    }
  }

  async deleteRecord(table, id) {
    const url = `${this.baseUrl}?table=${table}&id=${id}`;
    const res = await fetch(url, { method: 'DELETE', credentials: 'include' });
    if (!res.ok) throw new Error(`Error eliminando ${table} id=${id}`);
    return await res.json();
  }

  /**
   * Citas y bloqueos entre dos momentos (ambos incluidos), por orden de fecha.
   * Usar SIEMPRE esta para el calendario: getRecords("appointments") trae todas
   * las citas de la historia de la clinica.
   * @param {[string, string]} rango  ['AAAA-MM-DDTHH:MM', 'AAAA-MM-DDTHH:MM'] en hora local
   */
  async getAppointmentsBetween([start, end]) {
    const params = new URLSearchParams({ table: 'appointments', start, end });
    const res = await fetch(`${this.baseUrl}?${params}`, { credentials: 'include' });
    if (!res.ok) throw new Error('Error al obtener las citas');
    const data = await res.json();
    return this._normalizeDatesArray(data);
  }

  /**
   * Resumen de la pantalla principal (table=dashboard): indicadores, agenda del
   * dia, pacientes recientes. Todo calculado en el servidor sobre la BD de la sede.
   * @param {string} fecha  'AAAA-MM-DD' (dia local del navegador)
   * @param {{soloAgenda?: boolean}} [opts]  soloAgenda: solo las citas de ese dia
   * @returns {Promise<object>} lanza Error (con .status) si falla o la BD no esta disponible
   */
  async getDashboard(fecha, { soloAgenda = false } = {}) {
    const params = new URLSearchParams({ table: 'dashboard', fecha });
    if (soloAgenda) params.set('solo', 'agenda');
    const res = await fetch(`${this.baseUrl}?${params}`, { credentials: 'include' });
    // getConnection() responde {"error"} con HTTP 200 si la sede no tiene BD en
    // este entorno (p. ej. Mostoles en PRE): tambien es un fallo.
    const data = await res.json().catch(() => ({ error: 'Respuesta no valida del servidor' }));
    if (!res.ok || data.error) {
      const error = new Error(data.error || `Error ${res.status} al cargar el resumen`);
      error.status = res.status;
      throw error;
    }
    return data;
  }

  async updateState(id) {
    const estado = modalAppointmentStateInput.value;
    try {
      await this.editRecord('appointments', id, { estado });
      Alert.showStatusAlert('success', '¡Listo!', 'Estado actualizado correctamente', reloadPage);
    } catch (err) {
      Alert.showStatusAlert('error', '¡Error!', err.message, reloadPage);
    }
  }

  async updateMedico(id) {
    const medico = modalMedicoInput.value;
    try {
      await this.editRecord('appointments', id, { medico });
      Alert.showStatusAlert('success', '¡Listo!', 'Médico actualizado correctamente', goToControlPage);
    } catch (err) {
      Alert.showStatusAlert('error', '¡Error!', err.message, reloadPage);
    }
  }

  async getTreatmentsByClientId(clientId) {
    const params = new URLSearchParams({ table: 'treatments', client_id: clientId });
    const url = `${this.baseUrl}?${params}`;
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error(`Error al obtener tratamientos para el cliente ${clientId}`);
    const data = await res.json();
    return this._normalizeDatesArray(data);
  }

  async getPiecesByTreatmentId(treatmentId) {
    const params = new URLSearchParams({ table: 'pieces', treatment_id: treatmentId });
    const url = `${this.baseUrl}?${params}`;
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error(`Error al obtener piezas para el tratamiento ${treatmentId}`);
    const data = await res.json();
    return this._normalizeDatesArray(data);
  }

  async createPiece(pieceData) {
    return this.addRegister('pieces', pieceData);
  }

  async getPaymentsByTreatmentId(treatmentId) {
    return this.getRecordsP('payments', treatmentId);
  }

  // Vista general de pagos (panel de Admin): todos los pagos con nombre de
  // cliente + tratamiento y estado de factura por pago.
  async getPaymentsGeneral() {
    const res = await fetch(`${this.baseUrl}?table=payments&vista=general`, { credentials: 'include' });
    if (!res.ok) throw new Error('Error al obtener los pagos');
    return res.json();
  }

  _normalizeDatesArray(array) {
    return array.map(rec => this._normalizeDateRecord(rec));
  }

  _normalizeDateRecord(record) {
    if (record && record.fecha) {
      record.fecha = record.fecha.replace(' ', 'T').slice(0, 16);
    }
    return record;
  }
}

export default new DB();
