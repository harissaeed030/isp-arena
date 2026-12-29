const bcrypt = require('bcryptjs');
const { uid } = require('./db');

const FIRST = ['Ahmed','Fatima','Ali','Ayesha','Bilal','Hira','Usman','Zainab','Hassan','Maryam','Omar','Noor','Imran','Sana','Kashif','Rabia','Adnan','Mahnoor','Tariq','Iqra','Salman','Amna','Faisal','Shazia','Naveed','Kiran','Junaid','Asma','Waqas','Hina','Zubair','Farah','Hamza','Laiba','Shahid','Nadia','Adeel','Sobia','Rizwan','Tayyaba','Kamran','Areeba','Danish','Maha','Arslan','Sidra','Muneeb','Anum'];
const LAST = ['Khan','Ahmed','Ali','Hussain','Iqbal','Sheikh','Malik','Raza','Shah','Qureshi','Butt','Chaudhry','Khan','Mahmood','Aslam','Rafiq','Siddiqui','Farooq','Javed','Anwar'];
const CITIES = ['Karachi','Hyderabad','Lahore','Islamabad','Rawalpindi','Faisalabad','Multan','Peshawar','Quetta','Sialkot','Gujranwala','Bahawalpur'];
const AREAS = ['Gulshan-e-Iqbal','DHA Phase 6','Clifton','North Nazimabad','PECHS','Johar Town','Model Town','Bahria Town','F-7 Markaz','G-11','Satellite Town','Wapda Town','Tariq Road','University Road','Cantt','Civil Lines','Old Town','New Town','Airport Road','Main Boulevard'];

function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function rand(min, max) { return Math.floor(Math.random() * (max - min + 1)) + min; }
function daysAgo(n) { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); }
function daysFromNow(n) { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); }
function monthKey(offset = 0) { const d = new Date(); d.setMonth(d.getMonth() - offset); return d.toISOString().slice(0, 7); }

function demoSeed() {
  const hash = (pw) => bcrypt.hashSync(pw, 10);

  const users = [
    { id: 'usr_super', name: 'Platform Owner', email: 'super@isparena.com', password: hash('super123'), role: 'super_admin', avatar: 'PO', active: true, tenantId: 'tnt_default', branchId: 'brn_main', tokenVersion: 0, createdAt: daysAgo(400) },
    { id: 'usr_admin', name: 'System Administrator', email: 'admin@isparena.com', password: hash('admin123'), role: 'admin', avatar: 'SA', active: true, createdAt: daysAgo(400) },
    { id: 'usr_manager', name: 'Sara Malik', email: 'manager@isparena.com', password: hash('manager123'), role: 'manager', avatar: 'SM', active: true, createdAt: daysAgo(380) },
    { id: 'usr_support', name: 'Bilal Ahmed', email: 'support@isparena.com', password: hash('support123'), role: 'support', avatar: 'BA', active: true, createdAt: daysAgo(350) },
    { id: 'usr_tech', name: 'Usman Tariq', email: 'tech@isparena.com', password: hash('tech123'), role: 'technician', avatar: 'UT', active: true, createdAt: daysAgo(340) },
    { id: 'usr_tech2', name: 'Hira Shah', email: 'tech2@isparena.com', password: hash('tech123'), role: 'technician', avatar: 'HS', active: true, createdAt: daysAgo(300) },
  ];

  const plans = [
    { id: 'pln_10', name: 'Basic 10 Mbps', speed: 10, upload: 5, price: 1499, dataCap: 100, type: 'home', features: ['10 Mbps download','5 Mbps upload','100 GB cap','Free router'], active: true, subscribers: 0 },
    { id: 'pln_20', name: 'Home 20 Mbps', speed: 20, upload: 10, price: 2199, dataCap: 250, type: 'home', features: ['20 Mbps download','10 Mbps upload','250 GB cap','Free router','24/7 support'], active: true, subscribers: 0 },
    { id: 'pln_30', name: 'Home 30 Mbps', speed: 30, upload: 15, price: 2999, dataCap: 500, type: 'home', features: ['30 Mbps download','15 Mbps upload','500 GB cap','Free router','Priority support'], active: true, subscribers: 0 },
    { id: 'pln_50', name: 'Pro 50 Mbps', speed: 50, upload: 25, price: 3999, dataCap: 1000, type: 'home', features: ['50 Mbps download','25 Mbps upload','1 TB cap','Free router + extender','Priority support'], active: true, subscribers: 0 },
    { id: 'pln_100', name: 'Pro 100 Mbps', speed: 100, upload: 50, price: 5999, dataCap: -1, type: 'home', features: ['100 Mbps download','50 Mbps upload','Unlimited data','Free router + extender','Static IP option'], active: true, subscribers: 0 },
    { id: 'pln_200', name: 'Fiber 200 Mbps', speed: 200, upload: 100, price: 8999, dataCap: -1, type: 'fiber', features: ['200 Mbps fiber','100 Mbps upload','Unlimited data','ONT + mesh WiFi','Dedicated support'], active: true, subscribers: 0 },
    { id: 'pln_500', name: 'Fiber 500 Mbps', speed: 500, upload: 250, price: 14999, dataCap: -1, type: 'fiber', features: ['500 Mbps fiber','250 Mbps upload','Unlimited data','ONT + mesh WiFi','Static IP','SLA 99.9%'], active: true, subscribers: 0 },
    { id: 'pln_1g', name: 'Fiber 1 Gbps', speed: 1000, upload: 500, price: 24999, dataCap: -1, type: 'fiber', features: ['1 Gbps fiber','500 Mbps upload','Unlimited data','ONT + mesh WiFi','Static IP','SLA 99.95%','Dedicated manager'], active: true, subscribers: 0 },
    { id: 'pln_biz50', name: 'Business 50 Mbps', speed: 50, upload: 50, price: 9999, dataCap: -1, type: 'business', features: ['50/50 Mbps symmetric','Unlimited data','Static IP','SLA 99.5%','Business support'], active: true, subscribers: 0 },
    { id: 'pln_biz100', name: 'Business 100 Mbps', speed: 100, upload: 100, price: 17999, dataCap: -1, type: 'business', features: ['100/100 Mbps symmetric','Unlimited data','Static IP','SLA 99.9%','Business support'], active: true, subscribers: 0 },
    { id: 'pln_biz1g', name: 'Enterprise 1 Gbps', speed: 1000, upload: 1000, price: 49999, dataCap: -1, type: 'business', features: ['1/1 Gbps symmetric','Unlimited data','/29 subnet','SLA 99.95%','Dedicated manager'], active: true, subscribers: 0 },
    { id: 'pln_student', name: 'Student 15 Mbps', speed: 15, upload: 7, price: 999, dataCap: 150, type: 'home', features: ['15 Mbps download','7 Mbps upload','150 GB cap','Free router'], active: true, subscribers: 0 },
  ];

  const customers = [];
  const subscriptions = [];
  const invoices = [];
  const payments = [];
  const usage = [];

  for (let i = 0; i < 48; i++) {
    const first = pick(FIRST); const last = pick(LAST);
    const name = `${first} ${last}`;
    const city = pick(CITIES); const area = pick(AREAS);
    const statusRoll = Math.random();
    const status = statusRoll < 0.78 ? 'active' : statusRoll < 0.88 ? 'suspended' : statusRoll < 0.95 ? 'pending' : 'churned';
    const plan = pick(plans);
    const custId = `cus_${String(i + 1).padStart(4, '0')}`;
    const joinDate = daysAgo(rand(20, 600));
    const cust = {
      id: custId,
      name,
      email: `${first.toLowerCase()}.${last.toLowerCase()}${i}@example.com`,
      phone: `03${rand(0, 9)}${rand(10000000, 99999999)}`,
      cnic: `${rand(10000, 99999)}-${rand(1000000, 9999999)}-${rand(1, 9)}`,
      city, area,
      address: `${rand(1, 400)}, ${area}, ${city}`,
      status,
      joinDate,
      planId: plan.id,
      balance: 0,
      notes: '',
    };
    customers.push(cust);

    const subId = `sub_${String(i + 1).padStart(4, '0')}`;
    subscriptions.push({
      id: subId,
      customerId: custId,
      planId: plan.id,
      status: status === 'active' ? 'active' : status === 'suspended' ? 'suspended' : status === 'churned' ? 'cancelled' : 'pending',
      installDate: joinDate,
      routerModel: pick(['TP-Link Archer C6','Huawei HG8145X6','ZTE F6600','D-Link DIR-825','MikroTik hAP ax3']),
      ipAddress: `10.${rand(0, 20)}.${rand(0, 255)}.${rand(2, 254)}`,
      ontSerial: `ONT${rand(100000, 999999)}`,
      bandwidthUsed: rand(5, 95),
    });

    // 6 months of invoices per customer (last 6 months)
    for (let m = 5; m >= 0; m--) {
      const invId = `inv_${custId.slice(4)}_m${m}`;
      const issueDate = monthKey(m) + '-05';
      const dueDate = monthKey(m) + '-20';
      const amount = plan.price;
      let invStatus = 'paid';
      if (m === 0) {
        const r = Math.random();
        invStatus = r < 0.55 ? 'paid' : r < 0.8 ? 'pending' : 'overdue';
      } else if (m === 1 && Math.random() < 0.15) invStatus = 'overdue';
      const paidAmount = invStatus === 'paid' ? amount : invStatus === 'overdue' && Math.random() < 0.5 ? Math.floor(amount * 0.5) : 0;
      invoices.push({
        id: invId,
        customerId: custId,
        planId: plan.id,
        month: monthKey(m),
        issueDate, dueDate,
        amount, paidAmount,
        status: invStatus,
        method: invStatus === 'paid' ? pick(['JazzCash','EasyPaisa','Bank Transfer','Card','Cash']) : null,
        createdAt: issueDate,
      });
      if (paidAmount > 0) {
        payments.push({
          id: uid('pay'),
          invoiceId: invId,
          customerId: custId,
          amount: paidAmount,
          method: pick(['JazzCash','EasyPaisa','Bank Transfer','Card','Cash']),
          date: dueDate,
          reference: `TXN${rand(100000, 999999)}`,
        });
      }
    }

    // usage last 30 days aggregated weekly
    const weekly = [];
    for (let w = 0; w < 8; w++) {
      weekly.push({ week: `W${w + 1}`, download: rand(20, 400), upload: rand(5, 120) });
    }
    usage.push({ id: uid('use'), customerId: custId, weekly, totalDownload: weekly.reduce((s, x) => s + x.download, 0), totalUpload: weekly.reduce((s, x) => s + x.upload, 0) });
  }

  // customer portal user linked to first active customer
  const portalCust = customers.find((c) => c.status === 'active');
  users.push({
    id: 'usr_customer', name: portalCust.name, email: 'customer@isparena.com', password: hash('customer123'),
    role: 'customer', avatar: portalCust.name.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase(),
    customerId: portalCust.id, active: true, createdAt: daysAgo(200),
  });

  const tickets = [
    { id: 'tkt_0001', customerId: customers[0].id, subject: 'Slow internet in evenings', category: 'Speed', priority: 'high', status: 'open', assignee: 'usr_support', createdAt: daysAgo(1), updatedAt: daysAgo(0), description: 'Speed drops below 5 Mbps after 7pm daily. Router restarted multiple times.', messages: [{ from: 'customer', text: 'Speed drops below 5 Mbps after 7pm daily.', date: daysAgo(1) }] },
    { id: 'tkt_0002', customerId: customers[1].id, subject: 'No connection since morning', category: 'Outage', priority: 'critical', status: 'in_progress', assignee: 'usr_tech', createdAt: daysAgo(0), updatedAt: daysAgo(0), description: 'Complete outage, ONT light red. Area also affected.', messages: [{ from: 'customer', text: 'No internet since 8am.', date: daysAgo(0) }, { from: 'support', text: 'Technician dispatched. ETA 2 hours.', date: daysAgo(0) }] },
    { id: 'tkt_0003', customerId: customers[2].id, subject: 'Upgrade to 100 Mbps', category: 'Billing', priority: 'low', status: 'resolved', assignee: 'usr_support', createdAt: daysAgo(5), updatedAt: daysAgo(3), description: 'Wants to upgrade plan from 50 to 100 Mbps.', messages: [{ from: 'customer', text: 'Please upgrade my plan.', date: daysAgo(5) }, { from: 'support', text: 'Upgraded. New plan active from next cycle.', date: daysAgo(3) }] },
    { id: 'tkt_0004', customerId: customers[3].id, subject: 'Router WiFi coverage issue', category: 'Hardware', priority: 'medium', status: 'open', assignee: null, createdAt: daysAgo(2), updatedAt: daysAgo(2), description: 'WiFi weak in bedroom, wants extender.', messages: [{ from: 'customer', text: 'WiFi weak in bedroom.', date: daysAgo(2) }] },
    { id: 'tkt_0005', customerId: customers[4].id, subject: 'Invoice amount incorrect', category: 'Billing', priority: 'medium', status: 'in_progress', assignee: 'usr_manager', createdAt: daysAgo(3), updatedAt: daysAgo(1), description: 'Charged for full month despite mid-month upgrade.', messages: [{ from: 'customer', text: 'Invoice shows full month charge.', date: daysAgo(3) }] },
    { id: 'tkt_0006', customerId: customers[5].id, subject: 'New connection request', category: 'Sales', priority: 'low', status: 'open', assignee: null, createdAt: daysAgo(0), updatedAt: daysAgo(0), description: 'Interested in Fiber 200 Mbps for home office.', messages: [{ from: 'customer', text: 'Interested in Fiber 200 Mbps.', date: daysAgo(0) }] },
  ];
  for (let i = 6; i < 24; i++) {
    const c = pick(customers);
    tickets.push({
      id: `tkt_${String(i + 1).padStart(4, '0')}`,
      customerId: c.id,
      subject: pick(['Frequent disconnections','High ping in games','Need static IP','Change address','Pause connection for 1 month','Router replacement','Data cap exceeded','Payment not reflected']),
      category: pick(['Speed','Outage','Billing','Hardware','Sales','Network']),
      priority: pick(['low','medium','high','critical']),
      status: pick(['open','in_progress','resolved','closed']),
      assignee: pick(['usr_support','usr_tech','usr_tech2','usr_manager', null]),
      createdAt: daysAgo(rand(0, 20)),
      updatedAt: daysAgo(rand(0, 5)),
      description: 'Customer reported issue via portal. Requires investigation.',
      messages: [{ from: 'customer', text: 'Please look into this issue.', date: daysAgo(rand(0, 10)) }],
    });
  }

  const nodes = [
    { id: 'nod_01', name: 'Karachi POP-1 (Gulshan)', city: 'Karachi', type: 'POP', capacity: 10, used: 7.2, status: 'online', uptime: 99.95, customers: 1420, lastCheck: new Date().toISOString() },
    { id: 'nod_02', name: 'Karachi POP-2 (DHA)', city: 'Karachi', type: 'POP', capacity: 10, used: 8.1, status: 'online', uptime: 99.9, customers: 1280, lastCheck: new Date().toISOString() },
    { id: 'nod_03', name: 'Hyderabad POP-1', city: 'Hyderabad', type: 'POP', capacity: 5, used: 3.4, status: 'online', uptime: 99.92, customers: 860, lastCheck: new Date().toISOString() },
    { id: 'nod_04', name: 'Lahore POP-1 (Johar Town)', city: 'Lahore', type: 'POP', capacity: 10, used: 6.8, status: 'online', uptime: 99.88, customers: 1150, lastCheck: new Date().toISOString() },
    { id: 'nod_05', name: 'Islamabad POP-1 (F-7)', city: 'Islamabad', type: 'POP', capacity: 10, used: 5.9, status: 'online', uptime: 99.97, customers: 980, lastCheck: new Date().toISOString() },
    { id: 'nod_06', name: 'Rawalpindi POP-1', city: 'Rawalpindi', type: 'POP', capacity: 5, used: 2.1, status: 'degraded', uptime: 98.5, customers: 540, lastCheck: new Date().toISOString() },
    { id: 'nod_07', name: 'Faisalabad POP-1', city: 'Faisalabad', type: 'POP', capacity: 5, used: 3.0, status: 'online', uptime: 99.8, customers: 620, lastCheck: new Date().toISOString() },
    { id: 'nod_08', name: 'Multan POP-1', city: 'Multan', type: 'POP', capacity: 5, used: 1.8, status: 'offline', uptime: 96.2, customers: 410, lastCheck: new Date().toISOString() },
    { id: 'nod_09', name: 'Peshawar POP-1', city: 'Peshawar', type: 'POP', capacity: 5, used: 2.6, status: 'online', uptime: 99.7, customers: 480, lastCheck: new Date().toISOString() },
    { id: 'nod_10', name: 'Core Router KHI-CORE-01', city: 'Karachi', type: 'Core', capacity: 100, used: 42, status: 'online', uptime: 99.99, customers: 0, lastCheck: new Date().toISOString() },
    { id: 'nod_11', name: 'Core Router ISB-CORE-01', city: 'Islamabad', type: 'Core', capacity: 100, used: 38, status: 'online', uptime: 99.99, customers: 0, lastCheck: new Date().toISOString() },
    { id: 'nod_12', name: 'Backbone KHI-ISB Link', city: 'Karachi–Islamabad', type: 'Backbone', capacity: 40, used: 18, status: 'online', uptime: 99.98, customers: 0, lastCheck: new Date().toISOString() },
  ];

  const jobs = [
    { id: 'job_0001', title: 'New fiber installation — Gulshan', customerId: customers[0].id, technicianId: 'usr_tech', type: 'installation', status: 'scheduled', date: daysFromNow(1), priority: 'high', notes: 'ONT + mesh WiFi install' },
    { id: 'job_0002', title: 'Outage repair — Rawalpindi POP', customerId: null, technicianId: 'usr_tech2', type: 'maintenance', status: 'in_progress', date: daysAgo(0), priority: 'critical', notes: 'Fiber cut suspected near Sat Town' },
    { id: 'job_0003', title: 'Router replacement — DHA', customerId: customers[1].id, technicianId: 'usr_tech', type: 'repair', status: 'completed', date: daysAgo(2), priority: 'medium', notes: 'Replaced faulty router' },
    { id: 'job_0004', title: 'Site survey — Bahria Town', customerId: customers[2].id, technicianId: 'usr_tech2', type: 'survey', status: 'scheduled', date: daysFromNow(3), priority: 'low', notes: 'Check duct availability' },
  ];
  for (let i = 4; i < 16; i++) {
    jobs.push({
      id: `job_${String(i + 1).padStart(4, '0')}`,
      title: pick(['Installation visit','Router swap','Fiber repair','Signal test','ONT replacement','Cable laying','Customer relocation']),
      customerId: pick(customers).id,
      technicianId: pick(['usr_tech','usr_tech2']),
      type: pick(['installation','repair','maintenance','survey']),
      status: pick(['scheduled','in_progress','completed']),
      date: daysFromNow(rand(-3, 7)),
      priority: pick(['low','medium','high']),
      notes: '',
    });
  }

  const notifications = [
    { id: uid('ntf'), title: 'Outage in Multan POP', message: 'Multan POP-1 is offline. Field team notified.', type: 'outage', read: false, date: new Date().toISOString() },
    { id: uid('ntf'), title: '12 invoices overdue', message: '12 invoices are overdue this month. Follow up required.', type: 'billing', read: false, date: new Date().toISOString() },
    { id: uid('ntf'), title: 'High utilization — Karachi POP-2', message: 'Karachi POP-2 at 81% capacity. Consider expansion.', type: 'network', read: true, date: daysAgo(1) },
    { id: uid('ntf'), title: 'New ticket: No connection', message: 'Critical ticket tkt_0002 opened.', type: 'ticket', read: false, date: new Date().toISOString() },
  ];

  // ---------- expenses (6 months, for P&L) ----------
  const EXPENSE_CATEGORIES = ['Bandwidth & Transit', 'Salaries', 'Office Rent', 'Electricity', 'Equipment', 'Marketing', 'Maintenance', 'Licenses & Fees'];
  const expenses = [];
  const baseMonthly = { 'Bandwidth & Transit': 950000, Salaries: 1450000, 'Office Rent': 320000, Electricity: 215000, Equipment: 380000, Marketing: 160000, Maintenance: 145000, 'Licenses & Fees': 90000 };
  for (let m = 5; m >= 0; m--) {
    EXPENSE_CATEGORIES.forEach((cat) => {
      const variance = 0.85 + Math.random() * 0.3;
      expenses.push({
        id: uid('exp'),
        category: cat,
        description: `${cat} — ${monthKey(m)}`,
        amount: Math.round((baseMonthly[cat] * variance) / 100) * 100,
        date: `${monthKey(m)}-${String(rand(1, 27)).padStart(2, '0')}`,
        month: monthKey(m),
        method: pick(['Bank Transfer', 'Cash', 'Card']),
        vendor: cat === 'Bandwidth & Transit' ? pick(['PTCL', 'Transworld', 'Cybernet']) : cat === 'Equipment' ? pick(['Huawei', 'TP-Link', 'MikroTik']) : 'Internal',
        createdBy: 'usr_admin',
      });
    });
  }

  // ---------- sales leads ----------
  const STAGES = ['new', 'contacted', 'survey', 'proposal', 'won', 'lost'];
  const SOURCES = ['Website', 'Facebook', 'Referral', 'Walk-in', 'Call Center', 'Field Canvass'];
  const leads = [];
  for (let i = 0; i < 18; i++) {
    const first = pick(FIRST); const last = pick(LAST);
    const stage = i < 4 ? 'new' : i < 7 ? 'contacted' : i < 10 ? 'survey' : i < 12 ? 'proposal' : i < 15 ? 'won' : 'lost';
    const plan = pick(plans);
    leads.push({
      id: `led_${String(i + 1).padStart(4, '0')}`,
      name: `${first} ${last}`,
      phone: `03${rand(0, 9)}${rand(10000000, 99999999)}`,
      email: `${first.toLowerCase()}.${last.toLowerCase()}${i}@example.com`,
      city: pick(CITIES),
      area: pick(AREAS),
      address: `${rand(1, 300)}, ${pick(AREAS)}`,
      source: pick(SOURCES),
      stage,
      planId: plan.id,
      value: plan.price,
      owner: pick(['usr_manager', 'usr_support']),
      notes: pick(['Interested in fiber', 'Needs static IP', 'Comparing providers', 'Wants business package', 'Requested survey', '']),
      createdAt: daysAgo(rand(0, 45)),
      updatedAt: daysAgo(rand(0, 5)),
    });
  }

  // ---------- inventory ----------
  const inventory = [];
  const DEVICES = [
    { name: 'TP-Link Archer C6 Router', category: 'Router', cost: 6500 },
    { name: 'MikroTik hAP ax3', category: 'Router', cost: 18500 },
    { name: 'Huawei HG8145X6 ONT', category: 'ONT', cost: 7800 },
    { name: 'ZTE F6600 ONT', category: 'ONT', cost: 6900 },
    { name: 'D-Link DIR-825 Router', category: 'Router', cost: 8200 },
    { name: '8-Port Gigabit Switch', category: 'Switch', cost: 4200 },
    { name: '1U Rackmount Server', category: 'Server', cost: 145000 },
    { name: 'SFP+ 10G Module', category: 'Module', cost: 9500 },
    { name: 'Fiber Patch Cord (SC/APC)', category: 'Cable', cost: 450 },
    { name: 'CAT6 Drum 305m', category: 'Cable', cost: 18500 },
    { name: 'OLT Chassis 8-Port GPON', category: 'OLT', cost: 480000 },
    { name: 'UPS 1500VA', category: 'Power', cost: 21000 },
  ];
  DEVICES.forEach((d, i) => {
    const total = rand(5, 60);
    const assigned = rand(0, Math.floor(total * 0.7));
    inventory.push({
      id: `itm_${String(i + 1).padStart(3, '0')}`,
      name: d.name,
      category: d.category,
      sku: `ISP-${d.category.slice(0, 3).toUpperCase()}-${1000 + i}`,
      total,
      assigned,
      inStock: total - assigned,
      cost: d.cost,
      location: pick(['Central Warehouse Karachi', 'Lahore Store', 'Islamabad Store', 'Technician Van']),
      supplier: pick(['Huawei', 'TP-Link', 'MikroTik', 'ZTE', 'Local Vendor']),
      reorderLevel: Math.max(3, Math.floor(total * 0.2)),
      updatedAt: daysAgo(rand(0, 20)),
    });
  });

  // ---------- audit log ----------
  const auditLog = [];
  const audits = [
    ['usr_admin', 'System Administrator', 'admin', 'Generated invoices', 'POST', '/invoices/generate'],
    ['usr_manager', 'Sara Malik', 'manager', 'Recorded invoice payment', 'PUT', '/invoices/inv_0001_m0/pay'],
    ['usr_support', 'Bilal Ahmed', 'support', 'Replied to ticket', 'POST', '/tickets/tkt_0002/message'],
    ['usrtech', 'Usman Tariq', 'technician', 'Updated field job', 'PUT', '/jobs/job_0002'],
    ['usr_admin', 'System Administrator', 'admin', 'Updated settings', 'PUT', '/settings'],
    ['usr_manager', 'Sara Malik', 'manager', 'Created plan', 'POST', '/plans'],
    ['usr_support', 'Bilal Ahmed', 'support', 'Created customer', 'POST', '/customers'],
    ['usr_admin', 'System Administrator', 'admin', 'Added network node', 'POST', '/network/nodes'],
    ['usr_manager', 'Sara Malik', 'manager', 'Converted lead to customer', 'POST', '/leads/led_0013/convert'],
    ['usr_admin', 'System Administrator', 'admin', 'Created staff user', 'POST', '/users'],
  ];
  for (let i = 0; i < 24; i++) {
    const a = audits[i % audits.length];
    auditLog.push({
      id: uid('aud'),
      at: new Date(Date.now() - rand(5, 3000) * 60_000).toISOString(),
      userId: a[0], userName: a[1], role: a[2], action: a[3], method: a[4], path: a[5],
      status: 200, ip: `10.0.${rand(0, 5)}.${rand(2, 250)}`,
    });
  }
  auditLog.sort((a, b) => b.at.localeCompare(a.at));

  const settings = {
    companyName: 'ISP Arena Pvt Ltd',
    tagline: 'Fast. Reliable. Connected.',
    currency: 'PKR',
    taxRate: 16,
    billingDay: 5,
    supportEmail: 'support@isparena.com',
    supportPhone: '0800-1234567',
    address: 'Office 12, Shahrah-e-Faisal, Karachi, Pakistan',
    maintenanceMode: false,
    automation: { enabled: false, graceDays: 3, disableRadius: true, disableMikrotik: false, notifyCustomer: true },
    billing: { taxPercent: 0, lateFeePercent: 0, lateFeeFlat: 0, lateFeeGraceDays: 5 },
    ai: { enabled: true, killSwitch: false, maxRunsPerDay: 200, requireApprovalForActions: true, requireDualControl: true, proposalTtlDays: 7 },
    events: { enabled: true, retentionDays: 30, maxRows: 5000 },
    workflows: { enabled: true, maxRulesPerTenant: 20, maxProposalsPerRun: 10 },
    security: { requireMfaForRoles: [] },
    integrations: {
      mikrotik: { host: null, port: 8728, user: null, pass: null, useTLS: false },
      radius: { enabled: false, dbHost: null, dbPort: 3306, dbName: 'radius', dbUser: null, dbPass: null },
      smtp: { host: null, port: 587, secure: false, user: null, pass: null, from: null },
      sms: { provider: null, apiKey: null, senderId: null },
      whatsapp: { phoneId: null, token: null },
      olt: { vendor: null, host: null, user: null, pass: null },
      gateway: { provider: null, merchantId: null, apiKey: null },
    },
  };

  const tenants = [
    { id: 'tnt_default', name: 'ISP Arena HQ', slug: 'isp-arena', domain: 'isparena.com', plan: 'enterprise', status: 'active', createdAt: daysAgo(400) },
  ];
  const branches = [
    { id: 'brn_main', tenantId: 'tnt_default', name: 'Head Office', code: 'HQ', city: 'Karachi', address: 'Office 12, Shahrah-e-Faisal', phone: '0800-1234567', status: 'active', createdAt: daysAgo(400) },
    { id: 'brn_lhr', tenantId: 'tnt_default', name: 'Lahore Branch', code: 'LHR', city: 'Lahore', address: 'Johar Town', phone: '042-1234567', status: 'active', createdAt: daysAgo(300) },
  ];
  for (const u of users) { if (!u.tenantId) u.tenantId = 'tnt_default'; if (!u.branchId) u.branchId = 'brn_main'; if (u.tokenVersion === undefined) u.tokenVersion = 0; }
  for (const c of customers) { if (!c.tenantId) c.tenantId = 'tnt_default'; if (!c.branchId) c.branchId = c.city === 'Lahore' ? 'brn_lhr' : 'brn_main'; }
  const stamped = {
    subscriptions, invoices, payments, tickets, jobs, leads, expenses,
    inventory, nodes, notifications, usage, auditLog,
  };
  for (const records of Object.values(stamped)) {
    for (const rec of records) { if (!rec.tenantId) rec.tenantId = 'tnt_default'; if (!rec.branchId) rec.branchId = 'brn_main'; }
  }

  return {
    tenants, branches, users, plans, customers, subscriptions, invoices, payments, tickets,
    nodes, jobs, notifications, usage, settings, expenses, leads, inventory, auditLog,
    suspensionLog: [], reminders: [], passwordResets: [], sessions: [], schemaVersion: 9,
    olts: [], onus: [], attendance: [], leaves: [], aiRuns: [], aiProposals: [], workflows: [], events: [], workflowRules: [], workflowRuns: [],
  };
}

// A production database must never inherit the demo accounts or demo business data.
// The first platform owner comes from ADMIN_EMAIL / ADMIN_PASSWORD; without them the
// boot fails loudly instead of silently creating admin/admin123.
const DEMO_ONLY_COLLECTIONS = [
  'customers', 'subscriptions', 'invoices', 'payments', 'tickets', 'nodes', 'jobs',
  'notifications', 'usage', 'expenses', 'leads', 'inventory', 'auditLog',
  'suspensionLog', 'reminders', 'passwordResets', 'sessions', 'attendance', 'leaves',
  'aiRuns', 'aiProposals', 'events', 'workflowRules', 'workflowRuns',
];

function productionSeed() {
  const email = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = String(process.env.ADMIN_PASSWORD || '');
  if (!email || !password) {
    throw new Error(
      'Refusing to seed a production database without ADMIN_EMAIL and ADMIN_PASSWORD. '
      + 'Set both (password >= 12 characters) or run with SEED_DEMO_USERS=true only for a throwaway demo host.'
    );
  }
  if (password.length < 12) {
    throw new Error('ADMIN_PASSWORD must be at least 12 characters for a production seed.');
  }
  const seed = demoSeed();
  for (const key of DEMO_ONLY_COLLECTIONS) {
    seed[key] = [];
  }
  seed.users = [{
    id: 'usr_owner', name: process.env.ADMIN_NAME || 'Platform Owner', email,
    password: bcrypt.hashSync(password, 10), role: 'super_admin', avatar: 'PO',
    active: true, tenantId: 'tnt_default', branchId: 'brn_main', tokenVersion: 0,
    createdAt: new Date().toISOString().slice(0, 10), mustChangePassword: false,
  }];
  seed.settings = {
    ...seed.settings,
    companyName: process.env.COMPANY_NAME || 'ISP Arena',
    supportEmail: process.env.SUPPORT_EMAIL || email,
    security: { ...(seed.settings.security || {}), requireMfaForRoles: [] },
  };
  return seed;
}

function buildSeed() {
  if (process.env.NODE_ENV === 'production' && process.env.SEED_DEMO_USERS !== 'true') {
    return productionSeed();
  }
  return demoSeed();
}

if (require.main === module) {
  const { writeDB } = require('./db');
  writeDB(buildSeed());
  console.log('Seeded database successfully.');
}

module.exports = { buildSeed, productionSeed };
