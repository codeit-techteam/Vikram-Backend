const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

function gstIssues(profile: {
  legalName: string;
  gstin: string;
  addressLine1: string;
  city: string;
  state: string;
  pincode: string;
}) {
  const issues: string[] = [];
  if (!profile.legalName.trim()) issues.push('legalName');
  if (!profile.gstin) issues.push('gstin');
  else if (!GSTIN_RE.test(profile.gstin)) issues.push('gstin');
  if (
    !profile.addressLine1.trim() ||
    !profile.city.trim() ||
    !profile.state.trim() ||
    !profile.pincode.trim()
  ) {
    issues.push('address');
  }
  return issues;
}

describe('GST configuration issues', () => {
  it('reports missing GSTIN instead of claiming compliance', () => {
    const issues = gstIssues({
      legalName: 'Bajriwala',
      gstin: '',
      addressLine1: 'Warehouse Road',
      city: 'Gurugram',
      state: 'Haryana',
      pincode: '122001',
    });
    expect(issues).toContain('gstin');
  });

  it('accepts a complete seller profile', () => {
    expect(
      gstIssues({
        legalName: 'Bajriwala',
        gstin: '06AAAAA0000A1Z5',
        addressLine1: 'Warehouse Road',
        city: 'Gurugram',
        state: 'Haryana',
        pincode: '122001',
      }),
    ).toEqual([]);
  });
});
