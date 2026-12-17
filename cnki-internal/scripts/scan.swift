// Optional macOS-only offline OCR. Read a local PDF page without changing the source file.
import Foundation
import PDFKit
import Vision

func stop(_ text: String) -> Never {
    FileHandle.standardError.write(Data((text + "\n").utf8))
    exit(2)
}
guard CommandLine.arguments.count >= 2 else { stop("scan.swift FILE.pdf [PAGE]") }
let file = URL(fileURLWithPath: CommandLine.arguments[1])
let number = CommandLine.arguments.count > 2 ? (Int(CommandLine.arguments[2]) ?? 0) : 1
guard let pdf = PDFDocument(url: file), number > 0, number <= pdf.pageCount,
      let page = pdf.page(at: number-1) else { stop("Invalid PDF page") }
let box = page.bounds(for: .cropBox)
guard box.width > 1 && box.height > 1 else { stop("Invalid page size") }
let factor = min(2600 / max(box.width, box.height), 4.5)
let size = NSSize(width: box.width * factor, height: box.height * factor)
let thumbnail = page.thumbnail(of: size, for: .cropBox)
guard let img = thumbnail.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    stop("Cannot render PDF")
}
let req = VNRecognizeTextRequest()
req.recognitionLevel = .accurate
req.recognitionLanguages = ["zh-Hans", "en-US"]
req.usesLanguageCorrection = false
let handler = VNImageRequestHandler(cgImage: img, options: [:])
do {
    try handler.perform([req])
    for line in req.results ?? [] {
        if let txt = line.topCandidates(1).first?.string { print(txt) }
    }
} catch { stop("Vision OCR unavailable") }
