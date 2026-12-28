/* ==========================================================================
   Quotation Studio - Content Data
   --------------------------------------------------------------------------
   All editable brochure text lives here. The app renders every page from
   this object, and the "Advanced Edit" panel writes back into it.

   This file is DATA ONLY - no logic. Template placeholders (replaced at
   render time by finance.js / render.js):
     {capacity}    e.g. "7 kWp"         {annualGen}  e.g. "10,220 kWh"
     {co2Annual}   e.g. "8.1"           {treesAnnual} e.g. "138"
     {company}     company name from the Branding section
   ========================================================================== */
'use strict';

// Separate from Agarwal's existing 1,700 kWp rooftop reference. Only supplied
// facts are published; tracking-axis type and yield are not inferred.
const TRACKING_PROJECT_IMAGE = 'assets/images/Tracking.png';
const TRACKING_PROJECT_DEFAULT = Object.freeze({
  name: 'Agarwal Technoplast Pvt. Ltd.',
  capacity: '500 kWp',
  installation: 'Ground-Mounted Solar Tracking',
  location: 'Pune, Maharashtra',
  img: 'PROJ_TRACKING'
});
const SUMATI_PROJECT_DEFAULT = Object.freeze({
  name: 'Sumati Heights CHS',
  location: 'Bavdhan, Pune, Maharashtra',
  capacity: '20 kWp',
  img: 'PROJ_3_4'
});

const CONTENT = {

  /* Elements shared across pages (edited once, applied everywhere) */
  shared: {
    footerTagline: 'Engineering Excellence • Trusted Performance',
    warrantyLine: '25-Year Module Performance Warranty'
  },

  /* ------------------------------------------------------------------ */
  /* PAGE 2 - Executive Proposal Summary                                 */
  /* ------------------------------------------------------------------ */
  exec: {
    eyebrow: 'PROPOSAL SUMMARY',
    heading: 'Your Solar Proposal at a Glance',
    sub: 'Your system, energy potential and turnkey delivery - at a glance.',
    systemHeroLabels: {
      generation: 'Estimated Monthly Generation',
      installed: 'Installed Solar Capacity',
      carbon: 'Estimated CO₂ Avoided / Year',
      monitoring: 'Remote Monitoring Access'
    },
    kpiSectionLabel: 'YOUR SYSTEM BY THE NUMBERS',
    systemKpis: {
      capacity: 'Proposed System Capacity', modules: 'Solar Modules',
      inverter: 'Inverter Rating', arrayArea: 'Module Area',
      technology: 'Module Technology', roof: 'Roof Type',
      annualGen: 'Estimated Year-1 Generation', lifetimeGen: 'Estimated 25-Year Generation'
    },
    systemNote: 'Monthly output is a year-one average. Monitoring needs compatible equipment, power and internet; not staffed support.',
    includedSectionLabel: 'WHAT YOU ARE GETTING',
    includedIntro: 'A complete turnkey rooftop solar system - engineered, supplied, installed and commissioned by {company}:'
  },

  /* ------------------------------------------------------------------ */
  /* PAGE 3 - About the company                                          */
  /* ------------------------------------------------------------------ */
  pageAbout: {
    eyebrow: 'ABOUT {companyCaps}',
    heading1: 'Engineering Excellence.',
    heading2: 'Powering Homes. Building Trust.',
    para1: 'KTM Energy Experts Pvt. Ltd. is a leading solar EPC company based in Pune, specialising in premium rooftop solar solutions for residential, commercial and industrial customers.',
    para2: 'With 11+ years of engineering excellence and 200+ executed projects, we deliver complete turnkey solutions - from design and engineering to installation, commissioning and after-sales support.',
    para3: 'Every project is engineered for maximum performance and long-term reliability, ensuring customers receive the highest value from their solar investment.',
    sectionLabel: 'WHY CUSTOMERS CHOOSE KTM',
    stats: [
      { icon: 'award',    value: '11+ Years',  title: 'Engineering Excellence', desc: 'Delivering reliable solar solutions since 2015' },
      { icon: 'sun',      value: '200+ Projects', title: 'Solar Projects Executed', desc: 'Across residential, commercial and industrial sectors.' },
      { icon: 'bolt',     value: '20+ MW',     title: 'Installed Projects', desc: 'Powering businesses and homes across India' },
      { icon: 'gear',     value: 'In-House',   title: 'Engineering & Structure Manufacturing', desc: 'Design, fabrication and installation under one roof.' }
    ],
    features: [
      { icon: 'drone',   title: 'Drone Survey', desc: 'Precision site mapping' },
      { icon: 'chart',   title: 'PVsyst Simulation', desc: 'Yield optimised design' },
      { icon: 'spark',   title: 'Innovative Projects', desc: 'Solar carport, solar trees, solar leakproof roof' },
      { icon: 'panel',   title: 'Tier-1 Components', desc: 'Global-grade equipment' },
      { icon: 'shield',  title: 'After-Sales Support', desc: 'Dedicated lifetime care' },
      { icon: 'badge',   title: 'ISO Certified Company', desc: 'ISO 9001, ISO 14001, ISO 45001' }
    ]
  },

  /* ------------------------------------------------------------------ */
  /* PAGE 4 - Why Rooftop Solar                                          */
  /* ------------------------------------------------------------------ */
  pageWhySolar: {
    heading: 'Why Rooftop Solar?',
    sub: 'One Smart Decision. 25+ Years of Savings.',
    para: 'Rooftop solar is more than an environmentally responsible choice - it is a long-term financial investment that reduces electricity expenses, protects against rising energy costs and increases the value of your property. With government incentives and a system life exceeding 25 years, there has never been a better time to invest in solar.',
    benefits: [
      { icon: 'rupee',  title: 'Save on Electricity Bills', desc: 'Eliminate up to 90% of your monthly electricity bill from day one of commissioning.' },
      { icon: 'shield', title: 'Protection Against Rising Tariffs', desc: 'Grid tariffs rise 5–8% annually. Solar locks your energy cost at near-zero for 25+ years.' },
      { icon: 'home',   title: 'Increase Property Value', desc: 'Solar-equipped properties command a measurable premium in resale and rental valuation.' },
      { icon: 'leaf',   title: 'Reduce Carbon Footprint', desc: 'A {capacity} system offsets approximately {co2Annual} tonnes of CO₂ annually - equivalent to planting {treesAnnual}+ trees.' },
      { icon: 'phone',  title: 'Smart Mobile Monitoring', desc: 'Real-time generation data, alerts and performance analytics - right on your smartphone.' },
      { icon: 'doc',    title: 'Government Subsidy & Net Metering', desc: 'Avail PM Surya Ghar subsidies and earn credits by exporting surplus power to the grid.' }
    ],
    highlight: 'A professionally designed {capacity} rooftop solar system can generate approximately {annualGen} units annually and deliver reliable clean energy for more than 25 years.'
  },

  /* ------------------------------------------------------------------ */
  /* PAGE 5 - Proposed Solution                                          */
  /* ------------------------------------------------------------------ */
  pageSolution: {
    heading: 'Your Proposed Solar Power Solution',
    sub: 'Initial Equipment & Design Basis',
    para: 'This proposal is an initial estimate based on the inputs shown. Roof measurements, shading, structural suitability and electricity data still need engineering verification. Detailed design and yield assessment follow the site review; supplied report links are listed under Technical Specification.',
    /* First spec cards (capacity, generation, modules) are generated automatically */
    specs: [
      { title: 'String Inverter', desc: 'High-efficiency string inverter with real-time Wi-Fi monitoring' },
      { title: 'Module Mounting Structure', desc: 'Hot-dip galvanized steel or aluminium - designed for the site wind load to IS 875 (Part 3):2015; the calculation sheet is shared before execution' },
      { title: 'Balance of System', desc: 'DC/AC protection, earthing and lightning arrestor included' },
      { title: 'Net Metering & Government Subsidy', desc: 'DISCOM-approved, end-to-end liaisoning included' },
      { title: 'Warranty', desc: '25 years module performance warranty' }
    ],
    includedLabel: "WHAT'S INCLUDED",
    /* mode:* descriptions follow the System Specification dropdowns in the form */
    included: [
      { icon: 'panel',  img: 'inc-modules.png', title: 'Premium Solar Modules', mode: 'module' },
      { icon: 'bolt',   img: 'inc-inverter.png', title: 'String Inverter', mode: 'inverter' },
      { icon: 'gear',   img: 'inc-mount.png', title: 'Durable Mounting Structure', mode: 'mount' },
      { icon: 'cable',  img: 'inc-cables.png', title: 'Cables & Protection', mode: 'cable' },
      { icon: 'wrench', img: 'inc-install.png', title: 'Professional Installation', desc: 'Certified engineers, leakproof roof penetration and clean cable management.' },
      { icon: 'phone',  img: 'inc-monitor.png', title: 'Monitoring & Support', desc: 'Wi-Fi generation monitoring with dedicated after-sales support.' }
    ]
  },

  /* ------------------------------------------------------------------ */
  /* PAGE 6 - Technical System Specification                             */
  /* ------------------------------------------------------------------ */
  pageTechSpec: {
    heading: 'Technical System Specification',
    sub: 'The Components Behind Your Generation',
    para: 'Every component is specified for compatibility, certified performance and long-term reliability \u2013 the exact equipment basis behind your generation estimate and quotation.',
    diagramTitle: 'SYSTEM OVERVIEW',
    diagramLabels: {
      array: 'Rooftop Solar',
      dcdb: 'DCDB',
      acdb: 'ACDB',
      exchange: 'Import / export',
      dc: 'DC',
      inverter: 'Inverter',
      ac: 'AC',
      meter: 'Bi-Directional Meter',
      grid: 'MSEDCL',
      home: 'Your Property',
      arrayValue: '{moduleCount} × {moduleWattage} Wp modules',
      inverterValue: '{inverterRating}',
      note: ''
    },
    groupsLabel: 'DETAILED SPECIFICATION',
    refsLabel: 'DESIGN & SIMULATION REFERENCES',
    refsPvsyst: 'PVsyst Performance Simulation',
    refsArka: 'Arka 3D Shading & Layout Design',
    refsNote: 'Externally prepared engineering documents for this site. The proposal presents their conclusions; the linked reports remain the authoritative source.',
    noteLabel: 'Note',
    note: 'Exact module and inverter models are confirmed at order confirmation. Substitutions, if any, are made only with equal or better certified products and communicated in writing.'
  },

  /* ------------------------------------------------------------------ */
  /* PAGE 7 - EPC Scope                                                  */
  /* ------------------------------------------------------------------ */
  pageScope: {
    heading: "What's Included in Your Solar Solution",
    sub: 'Complete Turnkey EPC Scope',
    para: 'Every KTM Energy Experts installation is a fully managed, end-to-end EPC engagement. The following scope covers everything required to deliver a safe, certified and high-performing rooftop solar system.',
    delivLabel: 'OUR TURNKEY EPC DELIVERABLES',
    deliverables: [
      { title: 'Supply of Solar Modules, Inverter, Module Mounting Structure & Balance of System (BOS)' },
      { title: 'Design, Engineering & Installation' },
      { title: 'Electrical Works, Earthing & Lightning Protection' },
      { title: 'Testing & Commissioning' },
      { title: 'Net Metering Arrangement & Subsidy Procedure' },
      { title: 'System Handover & Customer Training' }
    ],
    respLabel: 'CLIENT RESPONSIBILITIES',
    resp: [
      { icon: 'key',   title: 'Roof Access', desc: 'Safe and unobstructed rooftop access throughout the installation period.' },
      { icon: 'bolt',  title: 'Utilities at Site', desc: 'Water and electricity to be made available during installation.' },
      { icon: 'home',  title: 'Structural Adequacy', desc: 'Roof and building structure must be capable of bearing the system load.' },
      { icon: 'wifi',  title: 'Internet Service', desc: 'Internet service for remote monitoring of the system.' },
      { icon: 'doc',  title: 'Approvals & Signatures', desc: 'Society/property permissions and DISCOM documents signed as applicable.' },
      { icon: 'calendar',  title: 'Service Access', desc: 'Site access for commissioning, training and after-sales visits.' }
    ],
    addlLabel: 'ADDITIONAL SCOPE (IF REQUIRED)',
    addl: [
      { title: 'Civil Works', desc: 'Any civil or structural modifications beyond the agreed scope.' },
      { title: 'Load Enhancement', desc: 'DISCOM load enhancement charges, if applicable.' },
      { title: 'Electrical Modifications', desc: 'Additional internal electrical works beyond the agreed scope.' },
      { title: 'DISCOM Statutory Charges', desc: 'Statutory deposits, inspection fees and other DISCOM levies payable by the client.' }
    ],
    closing: 'Our integrated engineering, structure manufacturing and project execution capabilities ensure superior quality control, faster delivery and long-term system reliability.'
  },

  /* ------------------------------------------------------------------ */
  /* PAGE 8 - Installation Quality                                       */
  /* ------------------------------------------------------------------ */
  pageQuality: {
    heading: 'Installation Quality',
    sub: 'Precision in Every Connection.',
    para: 'A solar system is only as good as the hands that install it. Every KTM installation follows a documented engineering standard - trained certified crews, torque-specified fastening, protected roof penetrations and dressing-level electrical work - so your system performs safely, day after day, for decades.',
    standardsLabel: 'THE KTM INSTALLATION STANDARD',
    standards: [
      { icon: 'gear',   title: 'Engineered Mounting', desc: 'Structures designed by in-house engineers to the site wind load (IS 875 Part 3), torqued to specification and logged at handover.' },
      { icon: 'shield', title: 'Roof Protection', desc: 'Sealed, elevated roof penetrations - every one water-tested and the result recorded before handover.' },
      { icon: 'cable',  title: 'Neat Electrical Work', desc: 'Dressed cable trays, labelled connections and organised DC/AC routing - clean enough to inspect anytime.' },
      { icon: 'badge',  title: 'Safety First', desc: 'Certified crews with harnesses, helmets and PPE on every site - zero-compromise safety culture.' }
    ],
    checklistLabel: 'BEFORE WE HAND OVER',
    checklist: [
      { title: 'Torque Audit', desc: 'Every module clamp and structural bolt torque-checked against spec.' },
      { title: 'Earthing Test', desc: 'Earthing continuity and lightning protection resistance verified.' },
      { title: 'String Testing', desc: 'Open-circuit voltage and current of every string measured and logged.' },
      { title: 'Leak Check', desc: 'All roof penetrations water-tested - zero-leak confirmation.' },
      { title: 'Inverter Setup', desc: 'Grid settings, Wi-Fi monitoring and safety parameters configured.' },
      { title: 'Client Walkthrough', desc: 'System orientation, app monitoring and maintenance guidance demonstrated.' }
    ],
    promise: 'The KTM Workmanship Promise: every installation is covered by a 1-year workmanship warranty and a dedicated after-sales team - if anything is not right, we come back and make it right. No exceptions.'
  },

  /* ------------------------------------------------------------------ */
  /* PAGE 9 - Generation & Savings Analysis (charts)                     */
  /* ------------------------------------------------------------------ */
  pageSavings: {
    heading: 'Generation & Savings Analysis',
    sub: 'Projected From Your Actual Inputs',
    para: 'The projections below are modelled from the generation estimate, tariff and escalation assumptions stated for this proposal - with panel degradation applied year on year. They show exactly when your system pays for itself and what it earns beyond that.',
    chips: {
      annualGen: 'Year-1 Generation',
      annualSaving: 'Saving in Year 1',
      year25Saving: 'Saving in Year 25',
      effective: 'Effective Solar Cost'
    },
    chartCumTitle: 'CUMULATIVE SAVINGS VS NET INVESTMENT',
    chartCumNote: 'Savings cross your net investment in year {payback} - every rupee beyond that point is return.',
    chartAnnualTitle: 'PROJECTED ANNUAL SAVINGS (25 YEARS)',
    chartAnnualNote: 'Annual savings grow with the assumed tariff escalation of {escalation}%/yr, partially offset by panel degradation of {degradation}%/yr.',
    tableTitle: 'MILESTONE PROJECTION',
    tableHeaders: { year: 'After Year', cumSaving: 'Cumulative Savings', netPosition: 'Net Position', roi: 'Return on Investment' },
    assumptionsLabel: 'ASSUMPTIONS USED IN THIS PROJECTION',
    note: 'Projections are engineering estimates. Actual generation depends on site conditions, shading and weather; actual savings depend on DISCOM tariffs and your consumption pattern.'
  },

  /* ------------------------------------------------------------------ */
  /* PAGE 10 - Investment & Cost Breakdown                               */
  /* ------------------------------------------------------------------ */
  pageInvestment: {
    heading: 'Investment & Cost Breakdown',
    sub: '',
    desc: 'Your project price, applicable GST and estimated subsidy — clearly separated.',
    cards: {
      projectCost: 'Project Cost · Excluding GST',
      gstLine: 'GST',
      subsidy: 'Estimated Subsidy',
      subsidyCaptionAuto: 'PM Surya Ghar · Subject to approval',
      subsidyCaptionTopUp: 'PM Surya Ghar + Maharashtra state top-up (entered)',
      subsidyCaptionOverride: 'As per proposal',
      subsidyCaptionNA: 'Not applicable for this connection type',
      totalCost: 'Total Project Cost',
      totalCostCaption: 'Including GST',
      netInvestment: 'Effective Cost After Subsidy',
      netInvestmentCaption: 'Not the amount due to KTM'
    },
    paybackCard: { label: 'Estimated Payback', note: 'Projected solar savings', noRecovery: 'Within the 25-year projection' },
    rateChip: 'Quoted Rate',
    bridgeTitle: 'COST BUILD-UP',
    bomTitle: 'COST COMPOSITION',
    bomIntro: 'Indicative composition of the project cost (before GST), as entered for this proposal:',
    paymentLabel: 'PAYMENT SCHEDULE',
    paymentNote: 'Milestones as per agreement. Amounts shown against the total project cost including GST.',
    disclaimer: 'Generation and savings are estimates. Actual performance depends on site conditions, tariff and policy. Subsidy is subject to eligibility and approval.'
  },

  /* ------------------------------------------------------------------ */
  /* PAGE 10b - Financing & EMI (optional; shown when loan is entered)   */
  /* ------------------------------------------------------------------ */
  pageFinance: {
    eyebrow: 'OPTION 2 - FINANCE IT',
    heading: 'Finance Your Rooftop. Keep Your Cash.',
    sub: 'The Same System, Spread Across Easy Monthly Instalments',
    para: 'If you would rather preserve working capital, the same system can be financed. The figures below are computed from the loan amount, interest rate and tenure entered for this proposal - compared against the savings your system is projected to generate. Many customers find their savings cover most or all of the EMI.',
    recapLabel: 'LOAN ASSUMED',
    cards: {
      emi: 'Monthly EMI',
      interest: 'Total Interest over Tenure',
      saving: 'Monthly Saving - Year 1',
      outgo: 'Net Outgo - Year 1'
    },
    chartTitle: 'MONTHLY SAVINGS VS EMI OVER THE LOAN TENURE',
    crossing: 'From month {m} onward, your monthly savings overtake the EMI - the system funds its own repayment.',
    cashflowPositive: 'Projected Year-1 savings already exceed the EMI - cash-flow positive from the very first month.',
    note: 'EMI computed on the loan amount at {rate}% p.a. for {years} years using the standard reducing-balance formula; savings per the generation, tariff and escalation assumptions of this proposal. Actual loan terms, processing fees, eligibility and disbursement depend on your bank / NBFC.'
  },

  /* ------------------------------------------------------------------ */
  /* PAGE 11 - Why Choose KTM                                            */
  /* ------------------------------------------------------------------ */
  pageWhyKtm: {
    heading: 'Why Choose KTM Energy Experts?',
    sub: 'Engineering Excellence You Can Trust.',
    para: 'With over a decade of hands-on solar EPC experience, KTM Energy Experts brings a rare combination of in-house engineering capability, Tier-1 components and a customer-first philosophy to every project.',
    diffLabel: 'OUR DIFFERENTIATORS',
    differentiators: [
      { icon: 'gear',   title: 'In-House Structure Manufacturing', desc: 'Precision-engineered HDGI mounting structures, designed and manufactured in-house.' },
      { icon: 'drone',  title: 'Drone Site Survey', desc: 'Precision aerial mapping for accurate shadow analysis, roof measurement and layout planning.' },
      { icon: 'chart',  title: 'PVsyst Energy Simulation', desc: 'Site-specific yield assessment is prepared during the agreed engineering scope.' },
      { icon: 'shield', title: 'Quality & Safety First', desc: 'Installation, earthing and testing to IS 732, IS 3043, IS/IEC 60364-7-712 and the IEC 62446-1 schedule, with quality audits at every stage.' },
      { icon: 'wrench', title: 'End-to-End EPC & After-Sales Support', desc: 'From design to commissioning to long-term AMC - we are with you for the life of the system.' },
      { icon: 'star',   title: '4.8-Star Rated on Google', desc: '400+ verified customer reviews across Maharashtra.' }
    ],
    commitLabel: 'Five Commitments. Every Project. No Exceptions.',
    commitments: [
      { icon: 'rupee',  title: 'Transparent Pricing', desc: 'No hidden costs. Fixed price.' },
      { icon: 'panel',  title: 'Premium Components', desc: 'Tier-1 modules, inverters and BOS from globally certified manufacturers.' },
      { icon: 'wrench', title: 'Professional Installation', desc: 'Certified engineers, clean workmanship and leakproof roof penetrations.' },
      { icon: 'clock',  title: 'On-Time Delivery', desc: 'Structured project timelines with daily progress updates and zero delays.' },
      { icon: 'shield', title: 'Long-Term Support', desc: 'Dedicated after-sale team, remote monitoring and priority AMC response.' }
    ]
  },

  /* ------------------------------------------------------------------ */
  /* PAGE 12 - Projects Portfolio                                        */
  /* ------------------------------------------------------------------ */
  pageProjects: {
    featured: { ...TRACKING_PROJECT_DEFAULT },
    heading: 'Projects That Speak for Themselves',
    sub: 'Over 200 Successful Solar Installations Across Residential, Commercial & Industrial Sectors',
    categories: [
      {
        label: 'INDUSTRIAL ROOFTOP PROJECTS',
        projects: [
          { name: 'Agarwal Technoplast Pvt. Ltd.', location: 'Pune, Maharashtra', capacity: '1,700 kWp', img: 'PROJ_1_1' },
          { name: 'Serum Institute of India', location: 'Pune, Maharashtra', capacity: '700 kWp', img: 'PROJ_1_2' },
          { name: 'GRP Limited', location: 'Solapur, Maharashtra', capacity: '1,000 kWp', img: 'PROJ_1_3' }
        ]
      },
      {
        label: 'COMMERCIAL & SPECIAL PROJECTS',
        projects: [
          { name: 'ReachGlobal India Pvt. Ltd.', location: 'Pune, Maharashtra', capacity: '350 kWp', img: 'PROJ_2_1' },
          { name: 'City Pride Multiplex', location: 'Ratnagiri, Maharashtra', capacity: '500 kWp', img: 'PROJ_2_2' },
          { name: 'PAR Formulations Pvt. Ltd.', location: 'Indore, Madhya Pradesh', capacity: '250 kWp', img: 'PROJ_2_3' }
        ]
      },
      {
        label: 'RESIDENTIAL & SPECIALTY PROJECTS',
        projects: [
          { name: 'Bramha Emerald County', location: 'Pune, Maharashtra', capacity: '160 kWp', img: 'PROJ_3_1' },
          { name: 'Sumati Heights CHS', location: 'Bavdhan, Pune, Maharashtra', capacity: '20 kWp', img: 'PROJ_3_4' },
          { name: 'Prorigo Softwares Pvt. Ltd.', location: 'Pune, Maharashtra', capacity: '120 kWp', img: 'PROJ_3_2' },
          { name: 'Nerolac Paints', location: 'Bawal, Haryana', capacity: '65 kWp', img: 'PROJ_3_3' }
        ]
      }
    ]
  },

  /* ------------------------------------------------------------------ */
  /* PAGE 13 - Warranty & Installation Journey                           */
  /* ------------------------------------------------------------------ */
  pageWarranty: {
    heading: 'Warranty & Installation Journey',
    sub: 'Quality Assured. Professionally Delivered.',
    intro: 'From equipment installation to testing and handover, each stage follows the agreed project scope. The warranty coverage and installation milestones below give you a clear understanding of how your system will be delivered, what is covered and the support available after commissioning.',
    warrLabel: 'INDUSTRY-LEADING WARRANTY',
    warranties: [
      { icon: 'panel',  title: 'Solar Modules', b1: '25-Year Linear Performance Warranty', b2: '10-Year Product Warranty' },
      { icon: 'bolt',   title: 'String Inverter', b1: '5-Year Standard Warranty', b2: 'Extendable to 10 Years' },
      { icon: 'gear',   title: 'Mounting Structure', b1: '10-Year Structural Warranty', b2: 'Hot-dip galvanized GI' },
      { icon: 'shield', title: 'Installation Workmanship', b1: '1-Year KTM Workmanship Warranty', b2: 'Certified installation' }
    ],
    journeyLabel: 'YOUR INSTALLATION JOURNEY',
    steps: [
      { title: 'Order Confirmation', b1: 'Agreement signed', b2: 'Advance payment received', b3: 'Project kickoff initiated' },
      { title: 'Engineering', b1: 'DISCOM application filed', b2: 'Site survey completed', b3: 'Structural drawings finalised' },
      { title: 'Material Delivery', b1: 'Tier-1 modules delivered', b2: 'Inverter and BOS received', b3: 'Site inspection completed' },
      { title: 'Installation', b1: 'Structure erection', b2: 'Module mounting', b3: 'Cable routing and electrical works' },
      { title: 'Testing & Commissioning', b1: 'Insulation and grid sync check', b2: 'Performance verification', b3: '' },
      { title: 'Net Metering & Handover', b1: 'Bidirectional meter installed', b2: 'System handed over to client', b3: '' }
    ],
    closing: 'Every KTM rooftop solar system is engineered, installed and commissioned in accordance with industry best practices to ensure long-term safety, reliability and optimum performance.'
  },

  /* ------------------------------------------------------------------ */
  /* PAGE 14 - Terms & Conditions                                        */
  /* ------------------------------------------------------------------ */
  pageTerms: {
    heading: 'Terms & Conditions',
    sub: 'Clear. Fair. In Writing.',
    intro: 'The following terms apply to this proposal. Anything specific to your project agreed separately will always be confirmed in writing and takes precedence.',
    itemsLabel: 'TERMS OF THIS PROPOSAL',
    /* {validity} {duration} {jurisdiction} {company} are filled from the form */
    items: [
      { icon: 'target', title: 'Scope of Supply', desc: 'Supply, installation and commissioning of the rooftop solar system as described in the System Specification and EPC Scope sections of this proposal.' },
      { icon: 'coins', title: 'Price Basis', desc: 'Pricing is as per the Investment & Cost Breakdown section and excludes items listed under "Additional Scope", which are quoted separately if required.' },
      { icon: 'calendar', title: 'Proposal Validity', desc: 'This proposal and its pricing are valid for {validity} from the proposal date.' },
      { icon: 'payment', title: 'Payment Schedule', desc: 'Payments follow the schedule stated in the Investment section. Material remains the property of {company} until full payment is realised.' },
      { icon: 'truck', title: 'Delivery & Commissioning', desc: '{duration} Timelines begin on receipt of advance payment and are indicative of DISCOM liaisoning durations.' },
      { icon: 'institution', title: 'Government Subsidy', desc: 'Subsidy is governed by PM Surya Ghar / MNRE guidelines applicable at the time of installation. Eligibility, amounts and disbursal timelines are determined by the government and DISCOM and are beyond company control.' },
      { icon: 'meter', title: 'Net Metering', desc: 'DISCOM application, feasibility approval and bidirectional meter installation are subject to DISCOM processes, timelines and prevailing regulations.' },
      { icon: 'shield', title: 'Warranties', desc: 'Equipment warranties are provided by the respective OEMs and pass through to the customer. Workmanship warranty is provided by {company} as stated in the Warranty section.' },
      { icon: 'exclusion', title: 'Exclusions', desc: 'Civil or structural works beyond the agreed scope, load enhancement, additional internal electrical works and DISCOM statutory deposits or fees are excluded unless expressly included.' },
      { icon: 'tax', title: 'Taxes & Statutory Charges', desc: 'GST is charged as stated. Any revision in tax rates or statutory levies after the proposal date shall be adjusted at actuals.' },
      { icon: 'shieldAlert', title: 'Force Majeure', desc: 'Neither party is liable for delays caused by events beyond reasonable control, including natural events, government actions or supply-chain disruptions.' },
      { icon: 'scales', title: 'Jurisdiction', desc: 'This proposal is subject to the jurisdiction of courts at {jurisdiction}.' }
    ],
    footerValues: [
      { icon: 'leaf', label: 'Reliable\nSolutions' },
      { icon: 'users', label: 'Experienced\nTeam' },
      { icon: 'shield', label: 'Quality\nExecution' },
      { icon: 'chart', label: 'Long-Term\nValue' }
    ],
    noteLabel: 'IMPORTANT NOTE',
    note: 'This document is a commercial proposal, not a tax or legal advice. Please read all sections of this proposal together - the technical, financial and warranty sections form part of these terms.'
  },

  /* ------------------------------------------------------------------ */
  /* PAGE 15 - Acceptance, Next Steps & Contact                          */
  /* ------------------------------------------------------------------ */
  pageClosing: {
    bannerHeading: 'Together for a Greener Tomorrow.',
    bannerSub: 'Clean energy. Affordable today. Brighter tomorrow.',
    nextLabel: 'ENGINEERING INPUTS',
    thankHeading: 'Thank you.',
    footerReliable: 'Reliability',
    footerTeam: 'Experience',
    footerQuality: 'Quality',
    footerValue: 'Long-term value',
    thankNote: 'For considering us for your solar journey.',
    thankMessage: '',
    next: [
      { icon: 'doc', title: 'Electricity information', desc: 'Latest bill, tariff category & sanctioned load.' },
      { icon: 'drone', title: 'Roof & site information', desc: 'Roof dimensions, photos, shading & site access.' },
      { icon: 'sun', title: 'Scope confirmation', desc: 'Agree design assumptions, deliverables, fees & dates before engineering.' },
      { icon: 'calendar', title: 'Preferred visit window', desc: 'Preferred date and time, if a visit is needed.' }
    ],
    readyLabel: 'WHY ACT NOW',
    ready: [
      { icon: 'rupee',  title: 'Every Month Delayed Costs Money', desc: 'At the projected saving of {monthlySaving}/month, delay has a real price.' },
      { icon: 'doc',    title: 'Subsidy & Net-Metering Support', desc: 'We handle the complete PM Surya Ghar and DISCOM paperwork for you.' },
      { icon: 'calendar', title: 'Limited Installation Slots', desc: 'Crews are scheduled in order of confirmation - early sign-up secures your slot.' }
    ],
    acceptLabel: 'ACCEPTANCE & AUTHORISATION',
    acceptIntro: 'Signing below indicates acceptance of this proposal and authorises {company} to proceed with the survey, engineering and installation on the terms stated herein.',
    signCustomer: 'Accepted by (Customer)',
    signCustomerSub: 'Name, Signature & Date',
    signCompany: 'For {company}',
    signCompanySub: 'Authorised Signatory & Date',
    para: 'Thank you for considering {company} for your rooftop solar project. We are committed to delivering a safe, high-performing and beautifully installed solar system that serves you reliably for 25+ years.',
    disclaimer: 'This proposal is confidential and intended solely for the recipient. All technical specifications, pricing and commercial terms are valid for the stated proposal validity period unless revised in writing by {company}.'
  },

  /* ------------------------------------------------------------------ */
  /* PAGE - System Options comparison (visible when 2+ options are saved)*/
  /* ------------------------------------------------------------------ */
  pageOptions: {
    eyebrow: 'SYSTEM OPTIONS',
    heading: 'Choose What Fits You Best',
    sub: 'Side-by-side comparison, computed from your actual inputs',
    para: 'We have prepared more than one way to power your property. Every option below is a complete, installable system - compared on identical assumptions so you can choose with clarity. Ask us which one suits your roof and budget best.',
    tableLabel: 'OPTION COMPARISON',
    colCurrent: 'Current Design',
    recommendedBadge: 'Recommended',
    metrics: {
      capacity: 'System Capacity',
      modules: 'Solar Modules',
      annualGen: 'Year-1 Generation',
      annualSaving: 'Saving in Year 1',
      netInvestment: 'Net Investment',
      costPerWp: 'Effective Rate',
      payback: 'Payback Period',
      irr: 'Estimated IRR',
      lifetime: 'Savings over 25 Years',
      co2: 'CO₂ Offset / Year'
    },
    boldNote: 'Bold figures indicate the stronger value for you in that row.',
    chipsLead: 'At a glance',
    chips: {
      invest: 'Lowest investment',
      payback: 'Fastest payback',
      lifetime: 'Highest lifetime savings'
    },
    note: 'All figures are computed live from each option\u2019s design and the shared financial assumptions of this proposal. Subsidy applies to residential connections per PM Surya Ghar.'
  },

  /* Cover footer stats (page 1) */
  cover: {
    eyebrowByType: {
      residential: 'RESIDENTIAL SOLAR PROPOSAL',
      rwa: 'RWA / HOUSING SOCIETY SOLAR PROPOSAL',
      commercial: 'COMMERCIAL SOLAR PROPOSAL',
      industrial: 'INDUSTRIAL SOLAR PROPOSAL'
    },
    approvalLine: 'Govt. Approved EPC Contractor',
    titleLine1: 'YOUR ROOF',
    titleLine2: 'YOUR POWER',
    subtitleLine1: 'SOLAR SOLUTIONS',
    subtitleLine2: 'FOR A BRIGHTER TOMORROW',
    skyLine1: 'CLEAN ENERGY',
    skyLine2: 'BRIGHTER TOMORROW',
    benefits: [
      { title: 'CLEANER', desc: 'ENVIRONMENT' },
      { title: 'LOWER', desc: 'ELECTRICITY BILLS' },
      { title: 'RELIABLE', desc: 'LONG-TERM INVESTMENT' },
      { title: 'EXPERT', desc: 'EXECUTION SUPPORT' }
    ],
    footerBrand: 'KTM ENERGY EXPERTS',
    footerTagline: 'SOLAR TODAY. A BRIGHTER TOMORROW.',
    footerStat4: 'Pioneer in Net Metering - Maharashtra\u2019s First Net Metering Project',
    labels: {
      preparedFor: 'A DEDICATED PROPOSAL FOR',
      location: 'Location',
      systemSize: 'System Size',
      proposalNo: 'Proposal No.',
      coverDate: 'Date',
      systemType: 'System Type',
      capacityKpi: 'Project Capacity',
      savingsKpi: 'Est. Annual Savings',
      capacity: 'Project Capacity',
      date: 'Proposal Date',
      validTill: 'Valid Until',
      reference: 'Proposal Reference',
      preparedBy: 'Prepared By',
      version: 'Version'
    }
  }
};

/* --------------------------------------------------------------------------
   Portfolio thumbnails. Swap any file - or replace per project via
   Advanced Edit → Projects → each project block.
   -------------------------------------------------------------------------- */
const PROJECT_IMAGES = {
  PROJ_TRACKING: TRACKING_PROJECT_IMAGE,
  PROJ_1_1: 'assets/images/site-agarwal.jpg',
  PROJ_1_2: 'assets/images/site-serum.jpg',
  PROJ_1_3: 'assets/images/site-grp.jpg',
  PROJ_2_1: 'assets/images/site-reachglobal.jpg',
  PROJ_2_2: 'assets/images/site-citypride.jpg',
  PROJ_2_3: 'assets/images/site-par.jpg',
  PROJ_3_1: 'assets/images/site-bramha.jpg',
  PROJ_3_4: 'assets/images/site-sumati.jpg',
  PROJ_3_2: 'assets/images/site-prorigo.jpg',
  PROJ_3_3: 'assets/images/site-nerolac.jpg'
};

/* Migrate only exact legacy default copy; preserve customer-written edits.
   Both builder and customer view use this, so saved proposals get the same
   corrected engineering sequence without changing their financial inputs. */
const CONTENT_COPY_UPDATES = Object.freeze({
  "Transparent Pricing. Outstanding Long-Term Returns.": "",
  "Engineering Excellence • Premium Quality • Trusted Performance": "Engineering Excellence • Trusted Performance",
  "A professionally engineered {capacity} rooftop solar system is one of the highest-returning investments available to a property owner today - delivering guaranteed energy savings, government subsidies and inflation-proof returns for over 25 years.": "Your project price, applicable GST and estimated subsidy — clearly separated.",
  "Yield assessment is prepared during the agreed engineering scope, using verified site and equipment inputs-not generated automatically by this quotation.": "Site-specific yield assessment is prepared during the agreed engineering scope.",
  "PM Surya Ghar - auto-calculated": "PM Surya Ghar · Subject to approval",
  "Figures are engineering estimates based on the inputs above; actual generation and savings depend on site conditions, DISCOM tariff and policy at installation. Subsidy as per PM Surya Ghar slabs on the proposal date - subject to change.": "Generation and savings are estimates. Actual performance depends on site conditions, tariff and policy. Subsidy is subject to eligibility and approval.",
  /* Wind, water-tightness and blanket-compliance claims retired: a document
     that does not compute the wind load cannot call a structure "engineered for
     monsoon wind loads". Proposals saved before this get the honest wording. */
  "Hot-dip galvanized steel or aluminium - engineered for monsoon wind loads": "Hot-dip galvanized steel or aluminium - designed for the site wind load to IS 875 (Part 3):2015; the calculation sheet is shared before execution",
  "Structures designed by in-house engineers and torqued to specification - built to withstand decades of monsoon wind loads.": "Structures designed by in-house engineers to the site wind load (IS 875 Part 3), torqued to specification and logged at handover.",
  "Leakproof roof penetrations with sealed anchors and elevated structure design - your roof stays watertight.": "Sealed, elevated roof penetrations - every one water-tested and the result recorded before handover.",
  "IS/IEC-compliant installations with rigorous internal quality audits at every stage.": "Installation, earthing and testing to IS 732, IS 3043, IS/IEC 60364-7-712 and the IEC 62446-1 schedule, with quality audits at every stage.",
  "Solar Array": "Rooftop Solar",
  "DISCOM Grid": "MSEDCL (MSEB)",
  "Surplus generation is exported to the grid and credited via net metering.": "Conceptual grid-tied layout, not a wiring plan. Protection and import/export are subject to site design and DISCOM approval.",
  "Designed Specifically for Your Property": "Initial Equipment & Design Basis",
  "Every KTM solar installation begins with a precision site assessment and PVsyst energy simulation - ensuring your system is engineered for maximum yield, not just installed for minimum cost. The following specifications have been tailored to your roof geometry, orientation and local solar radiation data.": "This proposal is an initial estimate based on the inputs shown. Roof measurements, shading, structural suitability and electricity data still need engineering verification. Detailed design and yield assessment follow the site review; supplied report links are listed under Technical Specification.",
  "Every system is yield-optimised using PVsyst software before a single panel is installed.": "Site-specific yield assessment is prepared during the agreed engineering scope.",
  "1. Accept This Proposal": "Electricity information",
  "Sign below, or reply to us by email or WhatsApp - we take it from there.": "The latest bill, tariff category and sanctioned load help establish the design basis.",
  "2. Detailed Survey & Engineering": "Roof & site information",
  "{surveyWindow} drone survey, shadow analysis and final engineering after acceptance.": "Roof dimensions, photos, shading and access constraints support the feasibility review.",
  "3. Installation to Handover": "Scope confirmation",
  "Material delivery, professional installation, DISCOM net metering and full handover - as per the Installation Journey.": "Design assumptions, deliverables, any fees and dates are agreed before engineering proceeds.",
  "Call us today for a free site survey:": "An engineering request is not an installation order. Scope, fees and schedule require written confirmation.",
  "YOUR NEXT STEPS": "ENGINEERING INPUTS",
  "1. Review the proposal": "Electricity information",
  "Check the system, pricing and terms. Raise any questions before committing to an order.": "The latest bill, tariff category and sanctioned load help establish the design basis.",
  "2. Confirm interest": "Roof & site information",
  "Discuss site readiness with the team. The online next-step panel prepares one request for the selected engineering services.": "Roof dimensions, photos, shading and access constraints support the feasibility review.",
  "3. Agree the final scope": "Scope confirmation",
  "The team confirms feasibility, engineering scope, any fees and timelines before you approve the final order.": "Design assumptions, deliverables, any fees and dates are agreed before engineering proceeds.",
  "High-efficiency hybrid/string inverter with real-time Wi-Fi monitoring": "High-efficiency string inverter with real-time Wi-Fi monitoring",
  "Hybrid/String Inverter": "String Inverter",
  "Smart Inverter": "String Inverter"
});
function upgradeProposalContent(value) {
  const preservedDocStudio = value && typeof value === 'object' && value.documentStudio !== undefined
    ? JSON.parse(JSON.stringify(value.documentStudio))
    : undefined;
  const out = JSON.parse(JSON.stringify(value), (key, entry) =>
    typeof entry === 'string' && Object.prototype.hasOwnProperty.call(CONTENT_COPY_UPDATES, entry)
      ? CONTENT_COPY_UPDATES[entry] : entry);
  if (preservedDocStudio !== undefined && out && typeof out === 'object') {
    out.documentStudio = preservedDocStudio;
  }
  // Cover copy became fully live/editable after earlier proposals had already
  // saved the smaller cover object. Seed only missing keys; never overwrite a
  // customer's existing cover edits (including deliberately empty strings).
  if (out && out.cover && typeof out.cover === 'object') {
    const defaults = CONTENT.cover;
    Object.keys(defaults).forEach((key) => {
      if (!Object.prototype.hasOwnProperty.call(out.cover, key)) out.cover[key] = JSON.parse(JSON.stringify(defaults[key]));
    });
    out.cover.labels = { ...defaults.labels, ...(out.cover.labels || {}) };
  }
  if (out.pageSolution && Array.isArray(out.pageSolution.specs) && out.pageSolution.specs[0]) {
    const s0 = out.pageSolution.specs[0];
    if (s0.title === 'Inverter' && s0.desc === 'High-efficiency string inverter with real-time Wi-Fi monitoring') {
      s0.title = 'String Inverter';
    }
  }
  if (out.pageInvestment && out.pageInvestment.rateChip === 'Effective Rate') out.pageInvestment.rateChip = 'Quoted Rate';
  const investmentCards = out.pageInvestment && out.pageInvestment.cards;
  if (investmentCards) {
    if (investmentCards.projectCost === 'Project Cost') investmentCards.projectCost = 'Project Cost · Excluding GST';
    if (investmentCards.subsidy === 'Government Subsidy') investmentCards.subsidy = 'Estimated Subsidy';
    if (investmentCards.netInvestment === 'Net Investment') investmentCards.netInvestment = 'Effective Cost After Subsidy';
    if (investmentCards.netInvestmentCaption === 'Payable after subsidy') investmentCards.netInvestmentCaption = 'Not the amount due to KTM';
  }
  if (out.exec && out.exec.sub === 'Everything you need to know about your rooftop solar investment - on one page.') out.exec.sub = 'Your system, energy potential and turnkey delivery - at a glance.';
  if (out.exec && out.exec.systemHeroLabels && out.exec.systemHeroLabels.generation === 'Estimated Year-1 Generation') out.exec.systemHeroLabels.generation = 'Estimated Monthly Generation';
  if (out.exec && out.exec.systemKpis && !out.exec.systemKpis.annualGen) {
    out.exec.systemKpis.annualGen = 'Estimated Year-1 Generation';
    delete out.exec.systemKpis.monthlyGen;
  }
  if (out.exec && out.exec.systemNote === 'Energy and environmental figures are estimates; actual performance depends on site conditions and proposal assumptions.') out.exec.systemNote = 'Monthly output is a year-one average. Monitoring needs compatible equipment, power and internet; not staffed support.';
  if (out.exec && out.exec.systemHeroLabels && !out.exec.systemHeroLabels.monitoring) {
    out.exec.systemHeroLabels.monitoring = 'Remote Monitoring Access';
    delete out.exec.systemHeroLabels.delivery;
  }
  if (out.exec && out.exec.systemNote === 'Monthly generation is a year-one average, not a seasonal forecast. Actual output varies with site conditions and weather.') out.exec.systemNote = 'Monthly output is a year-one average. Monitoring needs compatible equipment, power and internet; not staffed support.';
  if (out.pageProjects && typeof out.pageProjects === 'object' && !Array.isArray(out.pageProjects)) {
    // Saved proposals from before this project get the new default. Never use
    // another proposal's in-memory edited values as migration defaults.
    if (!Object.prototype.hasOwnProperty.call(out.pageProjects, 'featured')) {
      out.pageProjects.featured = { ...TRACKING_PROJECT_DEFAULT };
    } else if (out.pageProjects.featured && typeof out.pageProjects.featured === 'object') {
      out.pageProjects.featured = { ...TRACKING_PROJECT_DEFAULT, ...out.pageProjects.featured };
      // Apply the newly confirmed location to the original blank reference,
      // without overwriting a proposal's custom project name or location.
      const project = out.pageProjects.featured;
      if (project.img === 'PROJ_TRACKING' && project.name === TRACKING_PROJECT_DEFAULT.name && project.location === '') {
        project.location = TRACKING_PROJECT_DEFAULT.location;
      }
    }
    const resCat = Array.isArray(out.pageProjects.categories) ? out.pageProjects.categories[2] : null;
    if (resCat && Array.isArray(resCat.projects) && resCat.projects.length === 3 &&
        !resCat.projects.some(p => p && (p.img === 'PROJ_3_4' || p.name === SUMATI_PROJECT_DEFAULT.name))) {
      const idx = resCat.projects.findIndex(p => p && p.img === 'PROJ_3_1');
      resCat.projects.splice(idx >= 0 ? idx + 1 : 1, 0, { ...SUMATI_PROJECT_DEFAULT });
    }
  }
  const oldStats = {
    '11+ Years of Engineering Excellence': 'Over a decade of delivering certified, high-performance solar EPC projects across India.',
    '200+ Projects Successfully Executed': 'A proven track record across residential, commercial and industrial installations.',
    '20+ MW Installed Capacity': 'One of the most experienced rooftop solar EPC teams in the region.'
  };
  if (out.pageWhyKtm && Array.isArray(out.pageWhyKtm.differentiators)) {
    out.pageWhyKtm.differentiators = out.pageWhyKtm.differentiators.filter(item => !item || !Object.prototype.hasOwnProperty.call(oldStats, item.title) || oldStats[item.title] !== item.desc);
  }
  return out;
}

// Keep the saved `featured` key compatible with earlier proposals, but display
// tracking as an ordinary industrial project in every project-list surface.
function portfolioCategories(page = CONTENT.pageProjects) {
  return page.categories.map((cat, index) => {
    if (index === 0 && page.featured) {
      return {
        ...cat,
        label: cat.label === 'INDUSTRIAL ROOFTOP PROJECTS' ? 'INDUSTRIAL SOLAR PROJECTS' : cat.label,
        projects: cat.projects.some(p => p.img === page.featured.img)
          ? cat.projects : [...cat.projects, page.featured]
      };
    }
    if (index === 2 && Array.isArray(cat.projects) && cat.projects.length === 3 &&
        !cat.projects.some(p => p && (p.img === 'PROJ_3_4' || p.name === SUMATI_PROJECT_DEFAULT.name))) {
      const copy = cat.projects.slice();
      const bIdx = copy.findIndex(p => p && p.img === 'PROJ_3_1');
      copy.splice(bIdx >= 0 ? bIdx + 1 : 1, 0, { ...SUMATI_PROJECT_DEFAULT });
      return { ...cat, projects: copy };
    }
    return cat;
  });
}

/* Export for Node-based tests (ignored in the browser) */
if (typeof module !== 'undefined' && module.exports) { module.exports = { CONTENT, PROJECT_IMAGES, upgradeProposalContent, portfolioCategories }; }

/* Cloud bridge handle (additive only — exposes the same objects the Studio already renders). */
if (typeof window !== 'undefined') { window.CONTENT = CONTENT; window.PROJECT_IMAGES = PROJECT_IMAGES; }
