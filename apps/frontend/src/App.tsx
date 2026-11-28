import { useState, useEffect } from 'react';

const API_BASE = {
  identity: 'http://localhost:4001',
  workflow: 'http://localhost:4002',
  certificate: 'http://localhost:4003',
  notification: 'http://localhost:4004',
  verification: 'http://localhost:4005',
  partner: 'http://localhost:4006',
};

const DEMO_USERS = [
  { role: 'TRAINING_CENTER_ADMIN', label: 'Training Center Admin (DL)', email: 'center@skillpass.gov.in', password: 'password123' },
  { role: 'DISTRICT_OFFICER', label: 'District Officer 1 (Rajesh)', email: 'district1@skillpass.gov.in', password: 'password123' },
  { role: 'DISTRICT_OFFICER', label: 'District Officer 2 (Priya)', email: 'district2@skillpass.gov.in', password: 'password123' },
  { role: 'QUALITY_REVIEWER', label: 'Quality Reviewer (Dr. Anita)', email: 'quality@skillpass.gov.in', password: 'password123' },
  { role: 'STATE_OFFICER', label: 'State Officer (Director Amit)', email: 'state@skillpass.gov.in', password: 'password123' },
  { role: 'CANDIDATE', label: 'Candidate (Rahul Sharma)', email: 'rahul.sharma@example.com', password: 'password123' },
];

export default function App() {
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [token, setToken] = useState<string>('');
  const [tab, setTab] = useState<'dashboard' | 'verify' | 'courses' | 'partner'>('dashboard');

  // Workflow & Batch state
  const [batches, setBatches] = useState<any[]>([]);
  const [certificates, setCertificates] = useState<any[]>([]);

  // Public verify state
  const [verifyCertNum, setVerifyCertNum] = useState<string>('');
  const [verifyResult, setVerifyResult] = useState<any>(null);
  const [verifyLoading, setVerifyLoading] = useState<boolean>(false);

  // Bulk Partner state
  const [bulkInput, setBulkInput] = useState<string>('CERT-2026-COUR-CANDIDAT\nCERT-2026-COUR-SAMPLE02');
  const [bulkResult, setBulkResult] = useState<any>(null);

  // Auto-connect SSE for live notifications
  useEffect(() => {
    const sse = new EventSource(`${API_BASE.workflow}/api/workflow/events`);
    sse.onmessage = (e) => {
      try {
        const payload = JSON.parse(e.data);
        console.log('Live SSE Event:', payload);
        if (payload.type === 'BATCH_CREATED' || payload.type === 'WORKFLOW_TRANSITION') {
          fetchBatches();
        }
      } catch (err) {}
    };
    return () => sse.close();
  }, []);

  const loginAs = async (email: string, pass: string) => {
    try {
      const res = await fetch(`${API_BASE.identity}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: pass }),
      });
      const data = await res.json();
      if (res.ok) {
        setToken(data.token);
        setCurrentUser(data.user);
        fetchBatches();
        fetchCertificates(data.token);
      } else {
        alert(data.error);
      }
    } catch (e: any) {
      alert('Login error: ' + e.message);
    }
  };

  const fetchBatches = async () => {
    try {
      const res = await fetch(`${API_BASE.workflow}/api/workflow/batches`);
      if (res.ok) setBatches(await res.json());
    } catch (e) {}
  };

  const fetchCertificates = async (tok: string) => {
    try {
      const res = await fetch(`${API_BASE.certificate}/api/certificates`, {
        headers: { Authorization: `Bearer ${tok}` },
      });
      if (res.ok) setCertificates(await res.json());
    } catch (e) {}
  };

  // Certificates Generated Table
  const [downloadingCert, setDownloadingCert] = useState<string | null>(null);

  const downloadCertificatePdf = async (certNumber: string) => {
    if (!token) {
      alert('Authentication required: Please log in before downloading certificates.');
      return;
    }

    setDownloadingCert(certNumber);
    try {
      const res = await fetch(`${API_BASE.certificate}/api/certificates/${certNumber}/download`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });

      if (!res.ok) {
        let errorMsg = `Download failed (HTTP ${res.status})`;
        try {
          const errData = await res.json();
          if (errData?.error) errorMsg = errData.error;
        } catch {
          if (res.status === 401) errorMsg = 'Session expired or invalid token. Please log in again.';
          else if (res.status === 403) errorMsg = 'Access Denied: You can only download your own certificate.';
          else if (res.status === 404) errorMsg = 'Certificate PDF not found on the secure volume.';
        }
        alert(errorMsg);
        return;
      }

      const blob = await res.blob();
      const blobUrl = window.URL.createObjectURL(blob);
      const tempLink = document.createElement('a');
      tempLink.href = blobUrl;
      tempLink.download = `${certNumber}.pdf`;
      document.body.appendChild(tempLink);
      tempLink.click();
      document.body.removeChild(tempLink);
      window.URL.revokeObjectURL(blobUrl);
    } catch (err: any) {
      alert(`Network error while downloading certificate: ${err?.message || 'Connection failed'}`);
    } finally {
      setDownloadingCert(null);
    }
  };

  const createBatchWithCandidates = async () => {
    if (!token) return alert('Log in as Training Center Admin first');
    const dummyCandidates = [
      { candidateId: 'GOV_IN_2026_001', name: 'Rahul Sharma', email: 'rahul.sharma@example.com', attendancePct: 88, theoryMarks: 72, practicalMarks: 85 },
      { candidateId: 'GOV_IN_2026_002', name: 'Sunita Patel', email: 'sunita.patel@example.com', attendancePct: 92, theoryMarks: 81, practicalMarks: 90 },
      { candidateId: 'GOV_IN_2026_003', name: 'Vikram Singh', email: 'vikram.singh@example.com', attendancePct: 60, theoryMarks: 35, practicalMarks: 40 }, // Ineligible
    ];

    const batchCode = 'BATCH_DL_' + Math.floor(1000 + Math.random() * 9000);
    try {
      const res = await fetch(`${API_BASE.workflow}/api/workflow/batches`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          courseCode: 'COURSE_SOLAR_TECH',
          batchCode,
          candidates: dummyCandidates,
        }),
      });
      const data = await res.json();
      if (res.ok) {
        alert(`Batch ${batchCode} created with ${data.batch.totalCandidates} candidates (${data.batch.eligibleCandidates} eligible)`);
        fetchBatches();
      } else {
        alert(data.error);
      }
    } catch (e: any) {
      alert(e.message);
    }
  };

  const submitBatch = async (batchId: string) => {
    const res = await fetch(`${API_BASE.workflow}/api/workflow/batches/${batchId}/submit`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      alert('Batch submitted for District Officer review');
      fetchBatches();
    } else {
      const data = await res.json();
      alert(data.error);
    }
  };

  const approveDistrict = async (batchId: string, decision: string) => {
    const res = await fetch(`${API_BASE.workflow}/api/workflow/batches/${batchId}/district-approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ decision, comments: 'Approved after verification' }),
    });
    const data = await res.json();
    if (res.ok) {
      alert(`District review recorded: ${data.nextStatus}`);
      fetchBatches();
    } else {
      alert(data.error);
    }
  };

  const approveState = async (batchId: string) => {
    const res = await fetch(`${API_BASE.workflow}/api/workflow/batches/${batchId}/state-approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ decision: 'APPROVED', comments: 'Final State Approval granted' }),
    });
    const data = await res.json();
    if (res.ok) {
      alert('Batch Final Approved! Event committed to Transactional Outbox for certificate generation.');
      fetchBatches();
      setTimeout(() => fetchCertificates(token), 3000);
    } else {
      alert(data.error);
    }
  };

  const checkPublicVerify = async () => {
    if (!verifyCertNum) return;
    setVerifyLoading(true);
    setVerifyResult(null);
    try {
      const res = await fetch(`${API_BASE.verification}/api/verify/${verifyCertNum.trim()}`);
      setVerifyResult(await res.json());
    } catch (e: any) {
      alert('Verification query failed: ' + e.message);
    } finally {
      setVerifyLoading(false);
    }
  };

  return (
    <div style={{ fontFamily: 'system-ui, -apple-system, sans-serif', maxWidth: '1200px', margin: '0 auto', padding: '1.5rem', color: '#0f172a' }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '2px solid #e2e8f0', paddingBottom: '1rem', marginBottom: '1.5rem' }}>
        <div>
          <h1 style={{ margin: 0, fontSize: '1.6rem', color: '#1e3a8a' }}>SkillPass Platform</h1>
          <p style={{ margin: '4px 0 0 0', color: '#64748b', fontSize: '0.9rem' }}>
            National Certificate Issuance &amp; Verification Distributed Architecture
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem' }}>
          <button onClick={() => setTab('dashboard')} style={{ padding: '0.5rem 1rem', background: tab === 'dashboard' ? '#1e3a8a' : '#f1f5f9', color: tab === 'dashboard' ? '#fff' : '#0f172a', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>Dashboard</button>
          <button onClick={() => setTab('verify')} style={{ padding: '0.5rem 1rem', background: tab === 'verify' ? '#1e3a8a' : '#f1f5f9', color: tab === 'verify' ? '#fff' : '#0f172a', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>Public Verification</button>
          <button onClick={() => setTab('partner')} style={{ padding: '0.5rem 1rem', background: tab === 'partner' ? '#1e3a8a' : '#f1f5f9', color: tab === 'partner' ? '#fff' : '#0f172a', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>Partner Bulk API</button>
        </div>
      </header>

      {/* Demo Account Switcher */}
      <section style={{ background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '6px', padding: '1rem', marginBottom: '1.5rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
          <strong>Switch Demo Role:</strong>
          {currentUser && (
            <span style={{ fontSize: '0.9rem', color: '#059669', background: '#ecfdf5', padding: '2px 8px', borderRadius: '4px' }}>
              Active: {currentUser.name} ({currentUser.role})
            </span>
          )}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
          {DEMO_USERS.map((u) => (
            <button
              key={u.email}
              onClick={() => loginAs(u.email, u.password)}
              style={{ padding: '6px 12px', fontSize: '0.85rem', background: currentUser?.email === u.email ? '#2563eb' : '#ffffff', color: currentUser?.email === u.email ? '#ffffff' : '#1e293b', border: '1px solid #94a3b8', borderRadius: '4px', cursor: 'pointer' }}
            >
              {u.label}
            </button>
          ))}
        </div>
      </section>

      {tab === 'dashboard' && (
        <main>
          {/* Action Row */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
            <h2 style={{ margin: 0, fontSize: '1.25rem' }}>Approval Workflow Batches</h2>
            {currentUser?.role === 'TRAINING_CENTER_ADMIN' && (
              <button
                onClick={createBatchWithCandidates}
                style={{ padding: '8px 16px', background: '#059669', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer', fontWeight: 600 }}
              >
                + Create Batch &amp; Import Candidates (Excel Validated)
              </button>
            )}
          </div>

          {/* Batches Table */}
          <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '6px', marginBottom: '2rem' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.9rem' }}>
              <thead style={{ background: '#f1f5f9', borderBottom: '1px solid #cbd5e1' }}>
                <tr>
                  <th style={{ padding: '10px' }}>Batch Code</th>
                  <th style={{ padding: '10px' }}>Course</th>
                  <th style={{ padding: '10px' }}>Candidates</th>
                  <th style={{ padding: '10px' }}>Status</th>
                  <th style={{ padding: '10px' }}>Rule Ver</th>
                  <th style={{ padding: '10px' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {batches.length === 0 ? (
                  <tr><td colSpan={6} style={{ padding: '1.5rem', textAlign: 'center', color: '#64748b' }}>No batches created yet. Click "+ Create Batch" to test.</td></tr>
                ) : (
                  batches.map((b) => (
                    <tr key={b.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '10px', fontWeight: 600 }}>{b.batch_code}</td>
                      <td style={{ padding: '10px' }}>{b.course_code}</td>
                      <td style={{ padding: '10px' }}>{b.eligible_candidates} / {b.total_candidates} Eligible</td>
                      <td style={{ padding: '10px' }}>
                        <span style={{ padding: '3px 8px', borderRadius: '4px', fontSize: '0.8rem', background: b.status === 'APPROVED' ? '#dcfce7' : '#fef9c3', color: b.status === 'APPROVED' ? '#166534' : '#854d0e' }}>
                          {b.status}
                        </span>
                      </td>
                      <td style={{ padding: '10px' }}>v{b.rule_version}</td>
                      <td style={{ padding: '10px' }}>
                        {b.status === 'DRAFT' && currentUser?.role === 'TRAINING_CENTER_ADMIN' && (
                          <button onClick={() => submitBatch(b.id)} style={{ padding: '4px 8px', fontSize: '0.8rem', background: '#2563eb', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>Submit</button>
                        )}
                        {(b.status === 'PENDING_DISTRICT_1' || b.status === 'PENDING_DISTRICT_2') && currentUser?.role === 'DISTRICT_OFFICER' && (
                          <button onClick={() => approveDistrict(b.id, 'APPROVED')} style={{ padding: '4px 8px', fontSize: '0.8rem', background: '#0284c7', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>Approve District</button>
                        )}
                        {b.status === 'PENDING_STATE_APPROVAL' && currentUser?.role === 'STATE_OFFICER' && (
                          <button onClick={() => approveState(b.id)} style={{ padding: '4px 8px', fontSize: '0.8rem', background: '#16a34a', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>Final Approve &amp; Issue</button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Certificates Generated Table */}
          <h2 style={{ fontSize: '1.25rem', marginBottom: '1rem' }}>Authoritative Certificates Generated</h2>
          <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '6px' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.9rem' }}>
              <thead style={{ background: '#f1f5f9', borderBottom: '1px solid #cbd5e1' }}>
                <tr>
                  <th style={{ padding: '10px' }}>Certificate Number</th>
                  <th style={{ padding: '10px' }}>Candidate Name</th>
                  <th style={{ padding: '10px' }}>Course</th>
                  <th style={{ padding: '10px' }}>Status</th>
                  <th style={{ padding: '10px' }}>Download</th>
                </tr>
              </thead>
              <tbody>
                {certificates.length === 0 ? (
                  <tr><td colSpan={5} style={{ padding: '1.5rem', textAlign: 'center', color: '#64748b' }}>No certificates issued yet. Approve a batch to trigger async issuance.</td></tr>
                ) : (
                  certificates.map((c) => (
                    <tr key={c.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                      <td style={{ padding: '10px', fontWeight: 600 }}>{c.certificate_number}</td>
                      <td style={{ padding: '10px' }}>{c.candidate_name}</td>
                      <td style={{ padding: '10px' }}>{c.course_code}</td>
                      <td style={{ padding: '10px' }}>{c.status}</td>
                      <td style={{ padding: '10px' }}>
                        <button
                          onClick={() => downloadCertificatePdf(c.certificate_number)}
                          disabled={downloadingCert === c.certificate_number}
                          style={{
                            padding: '6px 12px',
                            background: '#2563eb',
                            color: '#ffffff',
                            border: 'none',
                            borderRadius: '4px',
                            cursor: downloadingCert === c.certificate_number ? 'not-allowed' : 'pointer',
                            fontSize: '0.85rem',
                            fontWeight: 500,
                          }}
                        >
                          {downloadingCert === c.certificate_number ? 'Downloading...' : 'Download PDF'}
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </main>
      )}

      {tab === 'verify' && (
        <section style={{ maxWidth: '600px', margin: '0 auto', background: '#f8fafc', padding: '2rem', borderRadius: '8px', border: '1px solid #cbd5e1' }}>
          <h2 style={{ marginTop: 0 }}>Public Certificate Verification</h2>
          <p style={{ color: '#64748b', fontSize: '0.9rem' }}>
            Verifies live against the independent read-model in PostgreSQL without logging in.
          </p>
          <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1.5rem' }}>
            <input
              type="text"
              placeholder="e.g. CERT-2026-COUR-GOV_IN_2"
              value={verifyCertNum}
              onChange={(e) => setVerifyCertNum(e.target.value)}
              style={{ flex: 1, padding: '10px', border: '1px solid #94a3b8', borderRadius: '4px' }}
            />
            <button
              onClick={checkPublicVerify}
              disabled={verifyLoading}
              style={{ padding: '10px 20px', background: '#1e3a8a', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
            >
              {verifyLoading ? 'Querying...' : 'Verify'}
            </button>
          </div>

          {verifyResult && (
            <div style={{ background: '#fff', padding: '1.5rem', border: '1px solid #e2e8f0', borderRadius: '6px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ margin: 0 }}>{verifyResult.certificateNumber}</h3>
                <span style={{ padding: '4px 10px', borderRadius: '4px', fontWeight: 600, background: verifyResult.status === 'VALID' ? '#dcfce7' : '#fee2e2', color: verifyResult.status === 'VALID' ? '#15803d' : '#b91c1c' }}>
                  {verifyResult.status}
                </span>
              </div>
              {verifyResult.status !== 'NOT_FOUND' && (
                <div style={{ marginTop: '1rem', fontSize: '0.9rem', lineHeight: '1.6' }}>
                  <p><strong>Candidate:</strong> {verifyResult.candidate} (Privacy Protected)</p>
                  <p><strong>Course Code:</strong> {verifyResult.courseCode}</p>
                  <p><strong>Issued At:</strong> {verifyResult.issuedAt}</p>
                  <p><strong>Verification Count:</strong> {verifyResult.verificationCount}</p>
                  <p style={{ fontSize: '0.8rem', color: '#64748b', marginTop: '1rem' }}>{verifyResult.notice}</p>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {tab === 'partner' && (
        <section style={{ maxWidth: '800px', margin: '0 auto', background: '#ffffff', padding: '1.5rem', border: '1px solid #cbd5e1', borderRadius: '8px' }}>
          <h2>B2B Partner High-Throughput Bulk API</h2>
          <p style={{ color: '#64748b', fontSize: '0.9rem' }}>
            Verified via HMAC &amp; API Key. Supports up to 1,000 certificate queries in a single database round-trip.
          </p>
          <textarea
            rows={4}
            value={bulkInput}
            onChange={(e) => setBulkInput(e.target.value)}
            style={{ width: '100%', padding: '10px', fontFamily: 'monospace', border: '1px solid #cbd5e1', borderRadius: '4px' }}
          />
          <button
            onClick={async () => {
              const items = bulkInput.split('\n').map(s => s.trim()).filter(Boolean);
              const res = await fetch(`${API_BASE.partner}/api/partners/bulk-verify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'x-api-key': 'pk_live_skillpass_partner_corp_999' },
                body: JSON.stringify({ certificateNumbers: items }),
              });
              setBulkResult(await res.json());
            }}
            style={{ marginTop: '0.75rem', padding: '8px 16px', background: '#0f172a', color: '#fff', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
          >
            Execute Bulk Verification
          </button>

          {bulkResult && (
            <pre style={{ marginTop: '1rem', background: '#f8fafc', padding: '1rem', borderRadius: '4px', overflowX: 'auto', fontSize: '0.85rem' }}>
              {JSON.stringify(bulkResult, null, 2)}
            </pre>
          )}
        </section>
      )}
    </div>
  );
}
