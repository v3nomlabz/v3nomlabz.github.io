/* ==========================================================================
   V3NOM LABZ — SITE CONFIG
   Edit this file to change contact details, prices, materials and printer
   specs. Everything on the site (quote engine, materials section, contact
   links) reads from here.
   ========================================================================== */
window.V3NOM = {
  brand: 'V3nom Labz',

  /* ---- Contact ----------------------------------------------------------- */
  contact: {
    email: 'v3nomlabz@gmail.com',
    whatsapp: '919004300267',          // international format, digits only, no "+"
    phoneDisplay: '+91 90043 00267',
    location: 'Mumbai, India',
    instagram: 'https://www.instagram.com/v3nom.labz/',
    hours: 'Mon – Sat · 10:00 – 20:00',
    // Paste a form endpoint (e.g. 'https://formspree.io/f/xxxxxxx') to receive
    // contact messages directly. Leave '' to send through WhatsApp or email instead.
    formEndpoint: '',
  },

  /* ---- Money ------------------------------------------------------------ */
  currency: { code: 'INR', symbol: '₹', locale: 'en-IN' },

  /* ---- Printer limits (mm) --------------------------------------------- */
  buildVolume: { x: 256, y: 256, z: 256 },

  /* ---- Pricing model ----------------------------------------------------
     unit price = material (grams × price/g) + machine time (hours × rate)
     line       = unit × qty × finish multiplier × (1 − bulk discount)
     multicolour adds a fixed fee per print (see multicolor below)
     order      = (max(Σ lines + setup fee, minimum order) + multicolour) × express multiplier
  ------------------------------------------------------------------------ */
  pricing: {
    setupFee: 49,
    minimumOrder: 199,
    machineRate: 45,                        // per printer-hour
    expressMultiplier: 1.5,
    hoursPerDay: { standard: 20, express: 22 }, // printer-hours per day, used for lead times
    maxLeadDays: 30,                        // longer jobs say "we will confirm the date" instead
    maxQuantity: 10000,
    // Two discounts add up: by quantity of each part, and by the value of the whole order.
    // Together they never go above maxDiscount. Multicolour and setup are not discounted.
    maxDiscount: 0.30,
    orderDiscounts: [                       // by value of the printing, in rupees
      { min: 5000, off: 0.02 },
      { min: 15000, off: 0.03 },
      { min: 50000, off: 0.05 },
    ],
    bulkDiscounts: [                        // per part, by quantity
      { min: 5, off: 0.05 },
      { min: 10, off: 0.10 },
      { min: 25, off: 0.15 },
      { min: 50, off: 0.20 },
      { min: 100, off: 0.22 },
      { min: 500, off: 0.25 },
      { min: 1000, off: 0.28 },
    ],
    // Extra charge per multicolour print, by number of colours. A material's `multicolor`
    // value multiplies it (2 = double, 0 = not offered). Above the last tier, or when a
    // colour is not in stock, the customer is asked to send the file for a manual quote.
    multicolor: {
      tiers: [
        { max: 2, fee: 50 },
        { max: 4, fee: 75 },
        { max: 8, fee: 100 },
        { max: 12, fee: 150 },
        { max: 16, fee: 200 },
      ],
      timeFactor: 1.5,                      // multicolour prints take 50% longer
    },
  },

  /* ---- Thinnest wall we can print reliably (mm) --------------------------- */
  minWall: 0.8,

  /* ---- Quality presets -------------------------------------------------- */
  // 0.4 mm nozzle
  qualities: [
    { id: 'fine', name: 'Fine', layer: 0.12 },
    { id: 'detail', name: 'Detail', layer: 0.16 },
    { id: 'standard', name: 'Standard', layer: 0.20 },
    { id: 'fast', name: 'Fast', layer: 0.24 },
    { id: 'draft', name: 'Draft', layer: 0.28 },
  ],

  /* ---- Finishing -------------------------------------------------------- */
  finishes: [
    { id: 'raw', name: 'Raw', desc: 'Supports removed', mult: 1 },
    { id: 'sanded', name: 'Sanded', desc: 'Smoothed surfaces', mult: 1.2 },
    { id: 'primed', name: 'Primed', desc: 'Sanded + primer, paint-ready', mult: 1.4 },
  ],

  /* ---- Materials in stock --------------------------------------------------
     density g/cm³ · pricePerGram feeds the quote total, never shown on the page · props are 1–5 ratings
     colors: name shown to customers, hex for the swatch and 3D preview
       grade: use when one colour is a different filament (e.g. high-speed)
       look:  'sparkle' or 'clear' for a special swatch
     multicolor: extra-charge multiplier (1 = normal, 2 = double, 0 = no multicolour)
     Add or delete a colour line here and the whole site updates.
  ------------------------------------------------------------------------ */
  materials: [
    {
      id: 'pla-plus', name: 'PLA+', density: 1.24, pricePerGram: 3, multicolor: 1,
      tagline: 'The all-rounder',
      desc: 'Crisp detail and tougher than regular PLA. Perfect for prototypes, décor, figurines and display pieces. Black is our high-speed PLA+ HS.',
      props: { strength: 3, flex: 1, heat: 1, detail: 5 },
      colors: [
        { name: 'Black', hex: '#0d0d0d', grade: 'PLA+ HS' },
        { name: 'Yellow', hex: '#ffc400' },
        { name: 'Red', hex: '#d62828' },
        { name: 'Orange', hex: '#ff7a00' },
        { name: 'Blue', hex: '#1d5fe0' },
      ],
    },
    {
      id: 'pla', name: 'PLA', density: 1.24, pricePerGram: 3, multicolor: 1,
      tagline: 'Lets the light through',
      desc: 'Transparent PLA for lampshades, light diffusers and display pieces. Printed parts look frosted and translucent rather than glass-clear.',
      props: { strength: 3, flex: 1, heat: 1, detail: 4 },
      colors: [{ name: 'Transparent', hex: '#dfe9ec', look: 'clear' }],
    },
    {
      id: 'petg', name: 'PETG', density: 1.27, pricePerGram: 4, multicolor: 1,
      tagline: 'Tough & chemical-resistant',
      desc: 'More impact-resistant than PLA with good chemical resistance. Great for functional parts.',
      props: { strength: 4, flex: 2, heat: 3, detail: 3 },
      colors: [
        { name: 'White', hex: '#f2f2f2' },
        { name: 'Blue Sparkle', hex: '#1f4fae', look: 'sparkle' },
        { name: 'Black', hex: '#0d0d0d' },
      ],
    },
    {
      id: 'abs-plus', name: 'ABS+', density: 1.06, pricePerGram: 4, multicolor: 2,
      tagline: 'Heat-resistant workhorse',
      desc: 'Durable, machinable and heat-resistant. Ideal for enclosures, automotive and mechanical parts. Black is our high-speed ABS+ HS.',
      props: { strength: 4, flex: 2, heat: 4, detail: 3 },
      colors: [
        { name: 'Black', hex: '#0d0d0d', grade: 'ABS+ HS' },
        { name: 'Red', hex: '#d62828' },
      ],
    },
    {
      id: 'asa', name: 'ASA', density: 1.07, pricePerGram: 5, multicolor: 2,
      tagline: 'Built for outdoors',
      desc: 'ABS-like strength with excellent UV and weather resistance. Made for parts that live in the sun.',
      props: { strength: 4, flex: 2, heat: 4, detail: 3 },
      colors: [
        { name: 'Grey', hex: '#8d9499' },
        { name: 'White', hex: '#f2f2f2' },
      ],
    },
    {
      id: 'tpu', name: 'TPU 95A', density: 1.21, pricePerGram: 7, multicolor: 0,
      tagline: 'Rubber-like flex',
      desc: 'Flexible, abrasion-resistant material. Phone cases, gaskets, grips, wheels and wearable parts.',
      props: { strength: 3, flex: 5, heat: 2, detail: 2 },
      colors: [{ name: 'Black', hex: '#0d0d0d' }],
    },
  ],
};
