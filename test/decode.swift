import Foundation
import CoreImage
let url=URL(fileURLWithPath:CommandLine.arguments[1])
let target="http://192.168.8.123:51826/"+String(repeating:"a",count:32)+"/"+String(repeating:"b",count:32)
let image=CIImage(contentsOf:url)!
let reader=CIDetector(ofType:CIDetectorTypeQRCode,context:CIContext(),options:[CIDetectorAccuracy:CIDetectorAccuracyHigh])!
let value=(reader.features(in:image).first as? CIQRCodeFeature)?.messageString
print("QR matches test LAN address:",value==target)
