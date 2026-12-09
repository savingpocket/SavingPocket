/**
 * User-Scoped Firestore REST API Client
 *
 * Authenticates every Firestore request with the verified user's own Firebase ID Token,
 * ensuring Firestore Security Rules natively enforce UID isolation on every operation.
 */

function getProjectId() {
  const projectId = (process.env.VITE_FIREBASE_PROJECT_ID || '').trim();
  if (!projectId) {
    throw new Error('VITE_FIREBASE_PROJECT_ID belum dikonfigurasi.');
  }
  return projectId;
}

function getBaseDocumentsUrl() {
  const projectId = getProjectId();
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents`;
}

function getFullDocumentName(docPath) {
  const projectId = getProjectId();
  const clean = sanitizeRelativePath(docPath);
  return `projects/${projectId}/databases/(default)/documents/${clean}`;
}

function sanitizeRelativePath(relPath) {
  const clean = String(relPath || '').replace(/^\/+|\/+$/g, '');
  if (!clean || clean.includes('..') || clean.includes('//')) {
    throw new Error('Invalid Firestore document path.');
  }
  return clean;
}

/**
 * Ensures the path is strictly inside `users/{uid}` (or a subcollection of `users/{uid}`).
 */
function assertUserScopedPath(uid, relPath) {
  const clean = sanitizeRelativePath(relPath);
  if (clean !== `users/${uid}` && !clean.startsWith(`users/${uid}/`)) {
    const err = new Error('Cross-user Firestore access attempt blocked.');
    err.code = 'CROSS_USER_FORBIDDEN';
    throw err;
  }
  return clean;
}

function toFirestoreValue(value) {
  if (value === null || value === undefined) {
    return { nullValue: null };
  }
  if (typeof value === 'boolean') {
    return { booleanValue: value };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { nullValue: null };
    if (Number.isInteger(value)) {
      return { integerValue: String(value) };
    }
    return { doubleValue: value };
  }
  if (typeof value === 'string') {
    return { stringValue: value };
  }
  if (value instanceof Date) {
    return { timestampValue: value.toISOString() };
  }
  if (Array.isArray(value)) {
    return {
      arrayValue: {
        values: value.map((item) => toFirestoreValue(item))
      }
    };
  }
  if (typeof value === 'object') {
    const fields = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        fields[k] = toFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(value) };
}

function fromFirestoreValue(val) {
  if (!val || typeof val !== 'object') return null;
  if ('nullValue' in val) return null;
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('stringValue' in val) return val.stringValue;
  if ('timestampValue' in val) return val.timestampValue;
  if ('arrayValue' in val) {
    return (val.arrayValue?.values || []).map((v) => fromFirestoreValue(v));
  }
  if ('mapValue' in val) {
    return fromFirestoreFields(val.mapValue?.fields || {});
  }
  return null;
}

function toFirestoreFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v !== undefined) {
      fields[k] = toFirestoreValue(v);
    }
  }
  return fields;
}

function fromFirestoreFields(fields) {
  const result = {};
  for (const [k, v] of Object.entries(fields || {})) {
    result[k] = fromFirestoreValue(v);
  }
  return result;
}

function extractDocId(fullName) {
  const parts = String(fullName || '').split('/');
  return parts[parts.length - 1] || '';
}

async function parseFirestoreError(response, fallbackMsg) {
  let detail = fallbackMsg;
  let statusCode = response.status;
  try {
    const body = await response.json();
    detail = body?.error?.message || fallbackMsg;
    if (body?.error?.status === 'PERMISSION_DENIED') statusCode = 403;
  } catch (_) {}
  const err = new Error(detail);
  err.status = statusCode;
  err.code = statusCode === 403 ? 'FIRESTORE_PERMISSION_DENIED' : 'FIRESTORE_ERROR';
  return err;
}

async function getDocument(uid, idToken, relPath) {
  const cleanPath = assertUserScopedPath(uid, relPath);
  const url = `${getBaseDocumentsUrl()}/${cleanPath}`;
  const response = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${idToken}`,
      Accept: 'application/json'
    }
  });

  if (response.status === 404) {
    return null;
  }
  if (!response.ok) {
    throw await parseFirestoreError(response, `Failed to read Firestore document ${cleanPath}`);
  }

  const doc = await response.json();
  return {
    id: extractDocId(doc.name),
    data: fromFirestoreFields(doc.fields || {}),
    createTime: doc.createTime || null,
    updateTime: doc.updateTime || null
  };
}

async function setDocument(uid, idToken, relPath, data) {
  const cleanPath = assertUserScopedPath(uid, relPath);
  const url = `${getBaseDocumentsUrl()}/${cleanPath}`;
  const response = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      fields: toFirestoreFields(data)
    })
  });

  if (!response.ok) {
    throw await parseFirestoreError(response, `Failed to write Firestore document ${cleanPath}`);
  }

  const doc = await response.json();
  return {
    id: extractDocId(doc.name),
    data: fromFirestoreFields(doc.fields || {}),
    updateTime: doc.updateTime || null
  };
}

async function deleteDocument(uid, idToken, relPath) {
  const cleanPath = assertUserScopedPath(uid, relPath);
  const url = `${getBaseDocumentsUrl()}/${cleanPath}`;
  const response = await fetch(url, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${idToken}`
    }
  });

  if (response.status === 404) return true;
  if (!response.ok) {
    throw await parseFirestoreError(response, `Failed to delete Firestore document ${cleanPath}`);
  }
  return true;
}

async function listCollection(uid, idToken, collectionPath, pageSize = 200) {
  const cleanPath = assertUserScopedPath(uid, collectionPath);
  const docs = [];
  let pageToken = null;

  do {
    const params = new URLSearchParams({ pageSize: String(pageSize) });
    if (pageToken) params.set('pageToken', pageToken);
    const url = `${getBaseDocumentsUrl()}/${cleanPath}?${params.toString()}`;

    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${idToken}`,
        Accept: 'application/json'
      }
    });

    if (response.status === 404) {
      return [];
    }
    if (!response.ok) {
      throw await parseFirestoreError(response, `Failed to list Firestore collection ${cleanPath}`);
    }

    const body = await response.json();
    for (const doc of body.documents || []) {
      docs.push({
        id: extractDocId(doc.name),
        data: fromFirestoreFields(doc.fields || {}),
        createTime: doc.createTime || null,
        updateTime: doc.updateTime || null
      });
    }
    pageToken = body.nextPageToken || null;
  } while (pageToken && docs.length < 1000);

  return docs;
}

/**
 * Atomic batch write/delete via Firestore `:commit` endpoint.
 * Each operation: { type: 'set', path, data } | { type: 'delete', path }
 */
async function commitBatch(uid, idToken, operations = []) {
  if (!operations.length) return { writeResults: [] };

  const writes = operations.map((op) => {
    const cleanPath = assertUserScopedPath(uid, op.path);
    const fullName = getFullDocumentName(cleanPath);

    if (op.type === 'delete') {
      return { delete: fullName };
    }
    return {
      update: {
        name: fullName,
        fields: toFirestoreFields(op.data)
      }
    };
  });

  const url = `${getBaseDocumentsUrl()}:commit`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ writes })
  });

  if (!response.ok) {
    throw await parseFirestoreError(response, 'Atomic Firestore batch commit failed.');
  }

  return response.json();
}

module.exports = {
  assertUserScopedPath,
  getDocument,
  setDocument,
  deleteDocument,
  listCollection,
  commitBatch
};
