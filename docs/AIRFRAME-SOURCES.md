# Airframe dimensions

Source URLs and the access date (20 December 2026) are recorded per type in
[airframes.js](../game/src/airframes.js). The table represents conventional
passenger versions. Engine and cabin options vary. Dimensions
are in metres and angles in degrees. Diameter denotes maximum fuselage width. R44 span denotes main rotor diameter and length
excludes rotor sweep. Its landing gear values represent the skid footprint.

Observed fields are taken from the linked manufacturer's specifications or
planning drawings. Estimated fields are modelling choices. Gear positions and
engine station are fractions of overall length measured from the nose. Track
is the full width between main gear centres. Engine offset is measured from the
centreline. Sweep and dihedral are approximate visual values, and window counts
represent a generic cabin layout. Engine diameter represents the external
nacelle, which varies by engine. Zero indicates an inapplicable dimension.
Aircraft configuration names and shape categories describe the visual model.
The S suffix is an internal label for sharklets.

The Airbus A320 family sources include drawings of sharklet variants. Fence
span is the nominal 34.1 m configuration. The 737-800 uses the winglet-equipped
span. The E190 and E195 represent first-generation aircraft. The CJ4 uses
Gen2 dimensions. The R44 uses fuselage length and main rotor diameter. Where a drawing or specification does not
supply an exact modelling parameter, the value remains Estimated. These
figures support visual simulation and are unsuitable for airport planning.

Only numeric facts and modelling assumptions are transcribed. No manufacturer drawing, manual, photo or model is redistributed. The source documents retain their publishers’ terms. The two Embraer manuals were checked through indexed copies. Direct access may vary.

## Vertical stabilizers

The [fin profiles](../game/src/aircraft-fin.js) are Estimated on 20 December 2026. They use distances forward from the tail in metres, independent of cabin length. The 737 profile follows the swept trailing edge and low dorsal extension in [Boeing D6-38A004, revision K, section 2.2.2](https://www.boeing.com/content/dam/boeing/v2/airports/acaps/737MAX_RevK.pdf#page=26). The 1.6 m tip chord is a visual estimate from the scale drawing. The -800 shares this approximation. The A319, A320 and A321 use the same fin dimensions across both wingtip variants, consistent with the [DLR family comparison](https://elib.dlr.de/141183/1/2020_dlrmagazine-164.pdf#page=10). The table retains each aircraft's overall height. The outline includes a small section inside the fuselage for a continuous join.
